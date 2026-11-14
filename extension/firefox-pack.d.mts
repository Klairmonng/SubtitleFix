export function resolveSigningConfig(env?: Record<string, string | undefined>): { apiKey: string; apiSecret: string };
export function packExtension(opts?: { sourceDir?: string; artifactsDir?: string }): Promise<{ extensionPath: string }>;
export function signExtension(opts?: {
  sourceDir?: string;
  artifactsDir?: string;
  env?: Record<string, string | undefined>;
}): Promise<{ id?: string; downloadedFiles: string[] }>;
