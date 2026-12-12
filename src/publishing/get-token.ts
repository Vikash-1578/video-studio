import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import fs from 'fs-extra';
import { google } from 'googleapis';

interface ClientSecrets {
  installed?: {
    client_id: string;
    client_secret: string;
    redirect_uris?: string[];
  };
  web?: {
    client_id: string;
    client_secret: string;
    redirect_uris?: string[];
  };
}

function extractAuthCode(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('No authorization code provided.');
  }

  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    const parsedUrl = new URL(trimmed);
    const code = parsedUrl.searchParams.get('code');
    if (!code) {
      throw new Error('Could not find a "code" query parameter in the pasted URL.');
    }
    return code;
  }

  return trimmed;
}

async function resolveSecretsPath(): Promise<string> {
  const candidates = [
    path.resolve(process.cwd(), 'data', 'client_secrets.json'),
    path.resolve(process.cwd(), 'data', 'client_secrets.json.json'),
  ];

  for (const candidate of candidates) {
    if (await fs.pathExists(candidate)) {
      return candidate;
    }
  }

  throw new Error(`Client secrets file not found at ${candidates[0]}.`);
}

async function main(): Promise<void> {
  const secretsPath = await resolveSecretsPath();

  const secrets = (await fs.readJson(secretsPath)) as ClientSecrets;
  const credentials = secrets.installed ?? secrets.web;
  if (!credentials?.client_id || !credentials?.client_secret) {
    throw new Error('Invalid client_secrets.json: missing client_id or client_secret.');
  }

  const redirectUri = credentials.redirect_uris?.[0] ?? 'http://localhost';
  const oauth2Client = new google.auth.OAuth2(
    credentials.client_id,
    credentials.client_secret,
    redirectUri,
  );

  const authUrl = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: ['https://www.googleapis.com/auth/youtube.upload'],
  });

  console.log('\n1. Open this URL in your browser and authorize the app:\n');
  console.log(authUrl);
  console.log('\n2. After approving, copy the "code" (or the full redirected URL) and paste it below.\n');

  const rl = createInterface({ input, output });
  try {
    const answer = await rl.question('Paste code or redirected URL: ');
    const code = extractAuthCode(answer);

    const { tokens } = await oauth2Client.getToken(code);
    if (!tokens.refresh_token) {
      console.error(
        '\nNo refresh_token returned. Revoke app access in your Google Account permissions and try again with prompt=consent.',
      );
      process.exitCode = 1;
      return;
    }

    console.log('\nAdd this line to your .env file:\n');
    console.log(`YOUTUBE_REFRESH_TOKEN=${tokens.refresh_token}\n`);
  } finally {
    rl.close();
  }
}

void main().catch((error: unknown) => {
  console.error('Failed to generate YouTube refresh token:', error);
  process.exitCode = 1;
});
