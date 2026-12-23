import type { AgentLogin } from '@madison/core/madison/agent-login';

/** One step: what to do, and the command or the setting it is about, shown as code on its own line. */
export interface SignInStep {
  text: string;
  code?: string;
}

/**
 * How a person signs Madison in to Claude in this setup. `key`: the field of the Anthropic API key, with the login of a subscription
 * as the second way. `command`: the command alone. `steps`: a credential in the settings of the agent that a person wrote there, and
 * only they can change. Sign-in is always Anthropic's own (docs/user/claude-login.md).
 */
export type SignIn = { way: 'key' | 'command' | 'steps'; reason: string | null; steps: SignInStep[] };

const RESTART: Record<AgentLogin['setup'], SignInStep> = {
  computer: { text: 'Restart Madison’s agent service.' },
  docker: { text: 'Start the agent again with the new value:', code: 'docker compose up -d agent' },
};

/** The way in, and why the login of before does not work; no reason when there was none. */
export function signInOf({ setup, kind, setting, loginSource }: Omit<AgentLogin, 'state' | 'plan'>): SignIn {
  const docker = setup === 'docker';
  // The page can store a key only for an agent in Docker, and only one from after `loginSource` asks for it.
  const way = docker && loginSource !== undefined ? 'key' : 'command';
  // A login of .env that does not work, and Claude Code did not say of which kind: the page has no field then, because .env wins.
  if (docker && loginSource === 'settings' && (kind === null || kind === 'login'))
    return { way: 'command', reason: 'Claude does not accept the login in .env.', steps: [] };
  if (kind === null) return { way, reason: null, steps: [] };
  if (kind === 'login') return { way, reason: 'Your Claude login has ended.', steps: [] };
  if (kind === 'token')
    return docker
      ? { way: 'command', reason: 'Claude does not accept the subscription token in .env.', steps: [] }
      : {
          way: 'steps',
          reason: 'Claude does not accept the subscription token of Madison’s agent.',
          steps: [
            { text: 'Take this setting out of the agent’s settings:', code: setting ?? 'CLAUDE_CODE_OAUTH_TOKEN' },
            { text: 'Run this and log in at Anthropic:', code: 'claude auth login' },
            RESTART[setup],
          ],
        };
  if (kind === 'api_key') {
    // `null`: the saved key was just removed, and the agent has not looked again yet.
    if (docker && loginSource === null) return { way: 'key', reason: null, steps: [] };
    if (loginSource === 'app') return { way: 'key', reason: 'Claude does not accept the saved API key.', steps: [] };
    return {
      way: 'steps',
      reason: docker ? 'Claude does not accept the API key in .env.' : 'Claude does not accept the API key of Madison’s agent.',
      steps: [
        docker
          ? { text: 'Put a key that works in the .env file next to compose.yaml:', code: `${setting ?? 'ANTHROPIC_API_KEY'}=<the key>` }
          : { text: 'Put a key that works in this setting of the agent:', code: setting ?? 'ANTHROPIC_API_KEY' },
        RESTART[setup],
      ],
    };
  }
  if (kind === 'cloud')
    return {
      way: 'steps',
      reason: 'Your cloud provider does not accept the credentials of Madison’s agent.',
      steps: [
        {
          text: docker
            ? 'Correct the cloud credentials in the .env.claude file next to compose.yaml.'
            : 'Correct the cloud credentials in the settings of the agent.',
        },
        RESTART[setup],
      ],
    };
  return {
    way: 'steps',
    reason: 'Claude does not accept the credential of Madison’s agent.',
    steps: [
      { text: 'Correct the credential in the settings of Claude Code, for example the script in this setting:', code: 'apiKeyHelper' },
      RESTART[setup],
    ],
  };
}
