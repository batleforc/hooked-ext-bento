/*
 * /api/bento routes.
 *   view     the page (lib/view.js): GET ?path=, POST { op, agent?, workspace?, session?, form } from its buttons.
 *   issue    POST { launchKey } → the issue of the session's run (the bento_issue tool).
 *   comment  POST { launchKey, body } → a comment on it, as the agent (the bento_comment tool).
 * The issue and comment routes are POSTs so that a hub, which reads any GET of its machines, never
 * reaches them.
 */
import {
  useBentoContext, bentoUrl, readRunner, connect, disconnect, setProject, lookUp, startSession, readIssue, writeComment,
} from './server/bento.js';
import { listView, connectView, projectView, startView } from './lib/view.js';

async function view(path) {
  const [page, id] = String(path || '').split('/');
  if (page === 'connect') return connectView();
  const found = await lookUp();
  const projects = readRunner()?.projects || {};
  if (page === 'project') {
    const agent = found?.who?.agents.find((a) => a.id === id);
    if (agent) return projectView({ agent, project: projects[id] });
  }
  if (page === 'start') {
    const item = found?.sessions?.find((s) => s.session.id === id && s.session.status === 'pending');
    if (item) return startView({ item, workspace: found.who.workspace, project: projects[item.session.agent] });
  }
  return listView({ url: bentoUrl(), found, projects });
}

async function viewAction(ctx, request, { op, agent, workspace, session, form = {} }) {
  try {
    if (op === 'connect') {
      const who = await connect(form.key);
      return { flash: `Connected as ${who.name}`, view: '' };
    }
    if (op === 'project') { setProject(agent, form.project); return { flash: 'Saved', view: '' }; }
    if (op === 'disconnect') { disconnect(); return { flash: 'Disconnected', view: '' }; }
    if (op === 'start') {
      await startSession({ workspace, session, project: form.project }, ctx.publicOrigin(request));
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
