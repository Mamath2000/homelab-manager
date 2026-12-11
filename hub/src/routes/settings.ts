import type { FastifyInstance, FastifyRequest } from 'fastify';
import { settingsDiff } from '../audit.js';
import { settings } from '../db.js';
import type { HomeAssistantBridges } from '../homeassistant/bridge.js';
import { AGENT_TARGETS, agentBinary } from '../agentBinaries.js';
import { loadAgentSettings, maybeAutoUpdate } from '../agentUpdate.js';
import { hosts } from '../db.js';
import { SAFE_URL, TAILSCALE_HOST, agentCommands } from '../hubUrl.js';
import { loadPki } from '../pkiStore.js';
import { armWaves } from '../scheduler.js';
import { promoteAll } from '../updatePublication.js';
import { MAX_WAVES, cleanPublication, type UpdatePublication } from '../updateWaves.js';

// Agents: automatic update, hub URL, apt-get update interval and the binaries the hub distributes.
interface AgentBody {
  autoUpdate?: boolean;
  hubUrl?: string;
  checkIntervalHours?: number;
  agentPort?: number;
  tailscaleHub?: string;
  publication?: UpdatePublication;
}

const agentBody = {
  type: 'object',
  minProperties: 1,
  additionalProperties: false,
  properties: {
    autoUpdate: { type: 'boolean' },
    hubUrl: { type: 'string', maxLength: 256 },
    checkIntervalHours: { type: 'integer', minimum: 0, maximum: 720 },
    agentPort: { type: 'integer', minimum: 1, maximum: 65535 },
    tailscaleHub: { type: 'string', maxLength: 253 },
    // as they come, or 1 to 3 waves a day (HH:MM, time zone of the hub): checked by cleanPublication
    publication: {
      type: 'object',
      additionalProperties: false,
      required: ['mode'],
      properties: {
        mode: { type: 'string', enum: ['continuous', 'waves'] },
        times: { type: 'array', minItems: 1, maxItems: MAX_WAVES, items: { type: 'string', maxLength: 5 } },
      },
    },
  },
} as const;

export function registerAgentSettingsRoutes(app: FastifyInstance, bridges: HomeAssistantBridges) {
  const dto = async (req: FastifyRequest) => {
    const { _id, ...s } = await loadAgentSettings();
    const pki = await loadPki();
    const cmd = await agentCommands(req);
    return {
      ...s,
      binaries: AGENT_TARGETS.map((t) => agentBinary(t.arch, t.os)).filter((b) => b !== null),
      // what an admin needs to check the pinned certificates by hand
      tls: {
        agentUrl: cmd?.url ?? null,
        serverPin: pki.serverPin,
        caFingerprint: pki.caFingerprint,
        upgradeCommand: cmd?.upgrade ?? null,
        uninstallCommand: cmd?.uninstall ?? null,
      },
    };
  };

  app.get('/api/settings/agents', (req) => dto(req));

  app.put<{ Body: AgentBody }>('/api/settings/agents', { schema: { body: agentBody } }, async (req, reply) => {
    const current = await loadAgentSettings();
    const next = { ...current, ...req.body };
    next.hubUrl = next.hubUrl.trim().replace(/\/+$/, '');
    if (next.hubUrl && !SAFE_URL.test(next.hubUrl)) return reply.code(400).send({ error: 'URL du hub invalide (http(s)://hôte[:port][/chemin])' });
    next.tailscaleHub = next.tailscaleHub.trim();
    if (next.tailscaleHub && !TAILSCALE_HOST.test(next.tailscaleHub)) return reply.code(400).send({ error: 'adresse Tailscale invalide (nom d\'hôte ou IP, sans http:// ni port)' });
    const publication = req.body.publication ? cleanPublication(req.body.publication) : current.publication;
    if (!publication) return reply.code(400).send({ error: 'vagues invalides : 1 à 3 heures HH:MM distinctes' });
    next.publication = publication;
    await settings.replaceOne({ _id: 'agents' }, next, { upsert: true });
    req.auditNote = { details: settingsDiff(current, next) };
    if (next.hubUrl !== current.hubUrl) bridges.refresh();
    if (JSON.stringify(publication) !== JSON.stringify(current.publication)) {
      // back to continuous, or waves already passed with the new times: published at once (the cache follows the new setting)
      await loadAgentSettings();
      await promoteAll(Date.now(), publication);
      await armWaves();
    }
    if (next.autoUpdate && !current.autoUpdate) {
      for (const h of await hosts.find({}, { projection: { _id: 1 } }).toArray()) await maybeAutoUpdate(h._id);
    }
    return dto(req);
  });
}
