/** Packages extension/dist as a .zip and optionally signs an unlisted Firefox .xpi via Mozilla AMO. */
import { pathToFileURL } from 'node:url';
import webExt from 'web-ext';

const DEFAULT_SOURCE = 'dist';
const DEFAULT_ARTIFACTS = 'web-ext-artifacts';

/** Extracts required Mozilla AMO JWT credentials (`WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET`). */
export function resolveSigningConfig(env = process.env) {
  const apiKey = env.WEB_EXT_API_KEY?.trim();
  const apiSecret = env.WEB_EXT_API_SECRET?.trim();
  if (!apiKey || !apiSecret) {
    throw new Error(
      'Missing WEB_EXT_API_KEY or WEB_EXT_API_SECRET. Create free AMO API credentials at https://addons.mozilla.org/developers/addon/api/key/ and put them in your environment or .env.',
    );
  }
  return { apiKey, apiSecret };
}

/** Builds an unsigned .zip archive from `sourceDir` (ready for Dev/Nightly/ESR or manual AMO upload). */
export function packExtension({ sourceDir = DEFAULT_SOURCE, artifactsDir = DEFAULT_ARTIFACTS } = {}) {
  return webExt.cmd.build({ sourceDir, artifactsDir, overwriteDest: true }, { shouldExitProgram: false });
}

/** Submits `sourceDir` for Mozilla AMO unlisted signing and saves the signed .xpi in `artifactsDir`. */
export function signExtension({ sourceDir = DEFAULT_SOURCE, artifactsDir = DEFAULT_ARTIFACTS, env = process.env } = {}) {
  const { apiKey, apiSecret } = resolveSigningConfig(env);
  return webExt.cmd.sign(
    { sourceDir, artifactsDir, apiKey, apiSecret, channel: 'unlisted' },
    { shouldExitProgram: false },
  );
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isCli) {
  try {
    if (process.argv.includes('--sign')) await signExtension();
    else await packExtension();
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
