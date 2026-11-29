import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config();

export const config = {
  port: Number(process.env.PORT || 4000),
  flagsmithEnvKey: process.env.FLAGSMITH_ENVIRONMENT_KEY?.trim() || '',
  flagsmithOrgApiKey: process.env.FLAGSMITH_ORGANISATION_API_KEY?.trim() || '',
  flagsmithApiUrl:
    process.env.FLAGSMITH_API_URL?.trim() || 'https://edge.api.flagsmith.com/api/v1/',
  flagsmithAdminApiUrl:
    process.env.FLAGSMITH_ADMIN_API_URL?.trim() || 'https://api.flagsmith.com/api/v1/',
  flagsmithProjectId: process.env.FLAGSMITH_PROJECT_ID?.trim() || '',
  geminiApiKey: process.env.GEMINI_API_KEY?.trim() || '',
  geminiModel: process.env.GEMINI_MODEL?.trim() || 'gemini-4-hydrogen',
};

export function getIntegrationStatus() {
  return {
    flagsmithSdkLive: Boolean(config.flagsmithEnvKey),
    flagsmithAdminLive: Boolean(config.flagsmithEnvKey && config.flagsmithOrgApiKey),
    geminiLive: Boolean(config.geminiApiKey),
    geminiModel: config.geminiModel,
  };
}
