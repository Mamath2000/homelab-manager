import type { FastifyInstance } from 'fastify';
import { PbsBrowseError, checkPaths, closeBrowse, downloadFiles, listDir, openBrowse } from '../pbsBrowse.js';
import { PbsMountError, SOURCES } from '../pbsMount.js';
import type { PbsMountSource } from '../types.js';

// File explorer of a backup (pbsBrowse.ts): open (creates the volatile token), list a directory of an archive,
// download files, close. Admins only (profiles.ts): the contents of a backup may hold secrets.

const sessionParam = { type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: '^[0-9a-f]{32}$' } } } as const;

export function registerPbsBrowseRoutes(app: FastifyInstance) {
  const fail = (err: unknown) => (err instanceof PbsBrowseError || err instanceof PbsMountError ? { code: 400, error: err.message } : { code: 502, error: (err as Error).message });
  const uid = (req: { user?: { _id: unknown } }) => String(req.user?._id ?? '');

  app.post<{ Body: { source: PbsMountSource; groupId: string } }>(
    '/api/pbs-browse',
    { schema: { body: { type: 'object', additionalProperties: false, required: ['source', 'groupId'], properties: { source: { type: 'string', enum: SOURCES }, groupId: { type: 'string', maxLength: 400 } } } } },
    async (req, reply) => {
      try {
        const r = await openBrowse(req.body, uid(req));
        req.auditNote = { target: { kind: 'backup', id: req.body.groupId, name: r.label }, details: { source: req.body.source } };
        return r;
      } catch (err) {
        const f = fail(err);
        return reply.code(f.code).send({ error: f.error });
      }
    },
  );

  app.get<{ Params: { id: string }; Querystring: { time: number; archive: string; path: string; q?: string } }>(
    '/api/pbs-browse/:id/list',
    {
      schema: {
        params: sessionParam,
        querystring: {
          type: 'object',
          required: ['time', 'archive', 'path'],
          properties: { time: { type: 'integer', minimum: 1 }, archive: { type: 'string', maxLength: 128 }, path: { type: 'string', maxLength: 4096 }, q: { type: 'string', maxLength: 200 } },
        },
      },
    },
    async (req, reply) => {
      try {
        return await listDir(req.params.id, uid(req), req.query);
      } catch (err) {
        const f = fail(err);
        return reply.code(f.code).send({ error: f.error });
      }
    },
  );

  app.post<{ Params: { id: string }; Body: { time: number; archive: string; paths: string[] } }>(
    '/api/pbs-browse/:id/download',
    {
      schema: {
        params: sessionParam,
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['time', 'archive', 'paths'],
          properties: { time: { type: 'integer', minimum: 1 }, archive: { type: 'string', maxLength: 128 }, paths: { type: 'array', maxItems: 100, items: { type: 'string', maxLength: 4096 } } },
        },
      },
    },
    async (req, reply) => {
      try {
        const d = await downloadFiles(req.params.id, uid(req), req.body);
        req.auditNote = { target: { kind: 'backup', id: req.params.id }, details: { archive: req.body.archive, time: req.body.time, files: d.files, bytes: d.bytes, paths: req.body.paths } };
        const asciiName = d.filename.replace(/[^\x20-\x7e]|["\\]/g, '_');
        reply.header('Content-Type', d.contentType);
        reply.header('Content-Disposition', `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(d.filename)}`);
        reply.header('Cache-Control', 'no-store');
        reply.header('X-Content-Type-Options', 'nosniff');
        if (d.size != null) reply.header('Content-Length', d.size);
        return reply.send(d.stream);
      } catch (err) {
        const f = fail(err);
        return reply.code(f.code).send({ error: f.error });
      }
    },
  );

  // which of the files chosen another snapshot does not have
  app.post<{ Params: { id: string }; Body: { time: number; archive: string; paths: string[] } }>(
    '/api/pbs-browse/:id/check',
    {
      schema: {
        params: sessionParam,
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['time', 'archive', 'paths'],
          properties: { time: { type: 'integer', minimum: 1 }, archive: { type: 'string', maxLength: 128 }, paths: { type: 'array', maxItems: 200, items: { type: 'string', maxLength: 4096 } } },
        },
      },
    },
    async (req, reply) => {
      try {
        return await checkPaths(req.params.id, uid(req), req.body);
      } catch (err) {
        const f = fail(err);
        return reply.code(f.code).send({ error: f.error });
      }
    },
  );

  app.delete<{ Params: { id: string } }>('/api/pbs-browse/:id', { schema: { params: sessionParam } }, async (req, reply) => {
    await closeBrowse(req.params.id, uid(req), req.log);
    return reply.code(204).send();
  });
}
