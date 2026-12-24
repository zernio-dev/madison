'use client';

import type { AgentLogin } from '@madison/core/madison/agent-login';

import { AnthropicKeyPanel } from './AnthropicKeyPanel';
import { useSignInWatch } from './claude-login-api';
import { CommandLine } from './CommandLine';
import { signInOf } from './sign-in-steps';
import { ErrorMark } from '@/components/ui/marks';

/**
 * The one step that signs Madison in to Claude, the same on the first-run page, in Settings and in a chat: the open field of the
 * Anthropic API key and, under it, the login with a Claude subscription. Where the page has no field, the command for the terminal.
 */
export function ClaudeSignIn({ login, command, titled }: { login: AgentLogin; command: string | null; titled?: boolean }) {
  const { way, reason, steps } = signInOf(login);
  const follows = login.state === 'needed';
  return (
    <div className="space-y-3">
      {reason && login.state === 'needed' ? (
        <p className="text-sm text-foreground">
          <ErrorMark />
          {reason}
        </p>
      ) : null}
      {way === 'key' ? (
        <AnthropicKeyPanel
          subscription={command !== null}
          refused={follows && login.kind === 'api_key' && login.loginSource === 'app'}
          titled={titled}
        />
      ) : null}
      {way === 'command' && command ? <CommandLine command={command} follows={follows} /> : null}
      {way === 'steps' ? (
        <ol className="list-decimal space-y-2 pl-5 text-sm text-foreground">
          {steps.map((step) => (
            <li key={step.text}>
              {step.text}
              {step.code ? (
                <code className="mt-1 block w-fit max-w-full overflow-x-auto rounded-sm bg-muted px-2 py-1 font-mono text-xs">
                  {step.code}
                </code>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

/** The same step in the Claude row of the first-run page and of Settings: it follows the sign-in, and the page goes on by itself. */
export function ClaudeSignInRow({
  login,
  follow,
  onSignedIn,
  titled,
}: {
  login: AgentLogin;
  follow: boolean;
  onSignedIn: () => Promise<void>;
  /** Off where the row around it names the key and says its state. */
  titled?: boolean;
}) {
  const { command } = useSignInWatch({ follow, onSignedIn });
  return <ClaudeSignIn login={login} command={command} titled={titled} />;
}
