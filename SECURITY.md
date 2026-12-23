# Security

## Report a problem

Send an email to **support@zernio.com**. Do not open a public issue or discussion for a security problem.

Say what you found, how to repeat it, and which version or commit you used. Do not send real keys, tokens or customer data.

## What Madison protects

Madison reads ad accounts and runs an agent with a shell on your computer. These reports matter most:

- The agent applies, confirms or approves an ad change. It must only stage changes, and a person approves them.
- The agent, or a page it reads, gets a key, a token or a login session.
- Someone who is not on the allow list logs in.
- Local login answers a request from another computer.

A fix goes to the `main` branch, and then into the next release. An older release gets no fix.
