/*
 * The Bento page as a declarative view (docs/extensions.md, "Desktop page"). Pure: api.js hands it
 * what Bento says of this machine, its sessions and its projects.
 *   ''                 this machine's agents and their sessions (Start on a pending one, Open on a running one)
 *   'connect'          the form that takes this machine's key
 *   'project/<agent>'  the folder an agent's sessions run in
 *   'start/<session>'  the folder to start a pending session in
 */
const button = (label, action, extra = {}) => ({ type: 'button', label, action, ...extra });
const post = (body, extra = {}) => ({ post: 'view', body, ...extra });
const back = button('Cancel', { view: '' });

const STATUS_TONE = { pending: 'warn', running: 'ok', waiting: 'error' };

function sessionItem({ session, issue }) {
  const pending = session.status === 'pending';
  const badges = [
    { label: session.status, tone: STATUS_TONE[session.status] || 'muted' },
    ...(session.runs_on || []).map((l) => ({ label: l, tone: 'muted', mono: true })),
    ...(session.runner ? [{ label: session.runner, tone: 'muted', mono: true }] : []),
  ];
  const actions = pending
    ? [button('Start', { view: `start/${session.id}` }, { icon: 'play', tone: 'primary' })]
    : session.external_url ? [button('Open', { open: { url: session.external_url } })] : [];
  return {
    key: session.id,
    title: `${issue.identifier} · ${issue.title}`,
    subtitle: session.waiting_for ? `Waiting for: ${session.waiting_for}` : '',
    badges,
    actions,
  };
}

export function listView({ url, found, projects }) {
  const children = [{
    type: 'section',
    title: 'Bento',
    actions: found
      ? [
        button('Change the key', { view: 'connect' }),
        button('Disconnect', post({ op: 'disconnect' }, { confirm: 'Forget this machine\'s key?' }), { tone: 'danger' }),
      ]
      : [button('Connect this machine', { view: 'connect' }, { icon: 'plus', tone: 'primary' })],
  }];
  if (!url) children.push({ type: 'text', value: 'Set the Bento URL first: Settings → Extensions → Bento.', tone: 'warn' });
  if (!found) {
    children.push({ type: 'empty', text: 'Not connected. An admin registers this machine in Bento\'s Settings → Runners, and gives you its key.' });
    return { type: 'column', refresh: 10, children };
  }
  if (found.error) {
    children.push({ type: 'text', value: found.error, tone: 'error' });
    return { type: 'column', refresh: 10, children };
  }
  const { who, sessions } = found;
  children.push({ type: 'text', value: [`Registered as ${who.name}`, ...who.labels].join(' · '), tone: 'muted' });
  if (!who.agents.length) children.push({ type: 'empty', text: 'No agent to run yet: an admin picks them in Bento\'s Settings → Runners.' });
  for (const agent of who.agents) {
    const mine = sessions.filter((s) => s.session.agent === agent.id);
    children.push(
      { type: 'section', title: `${agent.name} · ${who.workspace_name}`, actions: [button('Project', { view: `project/${agent.id}` })] },
      { type: 'text', value: projects[agent.id] || 'hooked\'s default folder', tone: 'muted' },
      mine.length ? { type: 'list', items: mine.map(sessionItem) } : { type: 'empty', text: 'No session for this machine.' },
    );
  }
  return { type: 'column', refresh: 10, children };
}

export function connectView() {
  return {
    type: 'column',
    children: [
      { type: 'section', title: 'Connect this machine', actions: [back] },
      {
        type: 'form',
        id: 'connect',
        fields: [
          { type: 'text', key: 'key', label: 'Runner key', value: '', mono: true, hint: 'Shown once when an admin registers this machine, in Bento\'s Settings → Runners. Kept in this hooked\'s data, never in its settings.' },
        ],
        submit: button('Connect', post({ op: 'connect' }), { tone: 'primary' }),
      },
    ],
  };
}

export function projectView({ agent, project }) {
  return {
    type: 'column',
    children: [
      { type: 'section', title: agent.name, actions: [back] },
      {
        type: 'form',
        id: 'project',
        fields: [
          { type: 'text', key: 'project', label: 'Project', value: project || '', mono: true, hint: 'The repository its sessions run in, on this machine: each gets a worktree named after its issue. Empty: hooked\'s default folder.' },
        ],
        submit: button('Save', post({ op: 'project', agent: agent.id }), { tone: 'primary' }),
      },
    ],
  };
}

export function startView({ item, workspace, project }) {
  const { session, issue } = item;
  return {
    type: 'column',
    children: [
      { type: 'section', title: `Start ${issue.identifier}`, actions: [back] },
      { type: 'text', value: issue.title },
      {
        type: 'form',
        id: 'start',
        fields: [
          { type: 'text', key: 'project', label: 'Project', value: project || '', mono: true, hint: 'On this machine. A worktree named after the issue is made in it.' },
        ],
        submit: button('Start', post({ op: 'start', workspace, session: session.id }), { tone: 'primary', icon: 'play' }),
      },
    ],
  };
}
