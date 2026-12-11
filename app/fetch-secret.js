// Prints the contents of an AWS Secrets Manager secret to stdout. Used by entrypoint.sh to get the
// Codex login (auth.json) at start-up, when CODEX_AUTH_SECRET_ID is set.
//
// Why this exists: on Lambda the login cannot be passed as an environment variable. All of a
// function's variables together may not exceed 4096 bytes, and auth.json alone is about 4200.
// Fetching it from Secrets Manager instead works the same on Lambda, EC2 and ECS: the SDK finds
// whatever AWS identity the platform gives the container (Lambda execution role, EC2 instance
// profile, ECS task role) with no keys written anywhere.
const { SecretsManagerClient, GetSecretValueCommand } = require("@aws-sdk/client-secrets-manager");

const secretId = process.env.CODEX_AUTH_SECRET_ID;
if (!secretId) {
  console.error(JSON.stringify({ msg: "secret_fetch_failed", error: "CODEX_AUTH_SECRET_ID is not set" }));
  process.exit(1);
}

// AWS_REGION is set by Lambda and ECS. Elsewhere (EC2, a laptop) it can be given explicitly.
const region = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION;

new SecretsManagerClient({ region })
  .send(new GetSecretValueCommand({ SecretId: secretId }))
  .then((response) => {
    if (!response.SecretString) throw new Error("the secret has no text value");
    process.stdout.write(response.SecretString);
  })
  .catch((error) => {
    // Print the error class and message (e.g. AccessDeniedException, ResourceNotFoundException),
    // never the secret. These two words are what you need in the logs to fix a permission problem.
    console.error(JSON.stringify({ msg: "secret_fetch_failed", error: error.name, message: error.message }));
    process.exit(1);
  });
