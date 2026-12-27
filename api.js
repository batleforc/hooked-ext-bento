/*
 * /api/bento routes.
 *   view     the page (lib/view.js): GET ?path=, POST { op, agent?, session?, form } from its buttons.
 *   issue    POST { launchKey } → the issue of the session's run (the bento_issue tool).
 *   comment  POST { launchKey, body } → a comment on it, as the agent (the bento_comment tool).
 * The issue and comment routes are POSTs so that a hub, which reads any GET of its machines, never
 * reaches them.
 */
import {
  useBentoContext, bentoUrl, readAgents, addAgent, changeAgent, removeAgent, thisRunner, listSessions,
  startSession, readIssue, writeComment,
} from './server/bento.js';
import { listView, addView, editView, startView } from './lib/view.js';

async function view(path) {
  const [page, agentId, sessionId] = String(path || '').split('/');
  const runner = thisRunner();
  const agent = readAgents().find((a) => a.id === agentId);
  if (page === 'add') return addView();
  if (page === 'edit' && agent) return editView({ agent });
  if (page === 'start' && agent) {
    const found = (await listSessions()).find((x) => x.agent.id === agent.id);
    const item = found?.sessions.find((s) => s.session.id === sessionId && s.session.status === 'pending');
    if (item) return startView({ agent, item, runner });
  }
  return listView({ url: bentoUrl(), agents: await listSessions(), runner });
}

async function viewAction(ctx, request, { op, agent, session, form = {} }) {
  try {
    if (op === 'add') {
      const a = await addAgent(form);
      return { flash: `Added ${a.name}`, view: '' };
    }
    if (op === 'edit') { changeAgent(agent, form); return { flash: 'Saved', view: '' }; }
    if (op === 'remove') { removeAgent(agent); return { flash: 'Removed', view: '' }; }
    if (op === 'start') {
      await startSession({ agentId: agent, session, project: form.project }, ctx.publicOrigin(request));
      return { flash: 'Started: Open it from its line', view: '' };
    }
    return { error: 'unknown op' };
  } catch (e) {
    return { error: e.message || String(e) };
  }
}

export default (ctx) => {
  useBentoContext(ctx);
  const body = async (request) => (await ctx.readJson(request)) || {};
  const fail = (e) => ctx.fail(e.code === 400 || e.status === 400 ? 400 : 502, e.message || String(e));
  return {
    view: {
      GET: async (request) => ctx.json(await view(new URL(request.url).searchParams.get('path'))),
      POST: async (request) => ctx.json(await viewAction(ctx, request, await body(request))),
    },
    issue: {
      async POST(request) {
        try { return ctx.ok({ issue: await readIssue((await body(request)).launchKey) }); } catch (e) { return fail(e); }
      },
    },
    comment: {
      async POST(request) {
        const { launchKey, body: text } = await body(request);
        try { return ctx.ok({ comment: await writeComment(launchKey, text) }); } catch (e) { return fail(e); }
      },
    },
  };
};
