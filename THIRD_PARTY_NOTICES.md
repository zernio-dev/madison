# Third-party notices

Madison's own code has the licence in [`LICENSE`](LICENSE). This page lists the code and images in this repository that come from others. Packages that npm installs are not in the repository. Each one has its own licence in its folder.

## Code

### shadcn/ui

Some files in `apps/web/components/ui/` follow or come from [shadcn/ui](https://github.com/shadcn-ui/ui), and were changed.

> MIT License
>
> Copyright (c) 2023 shadcn
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

### AI Elements

The files in `apps/web/components/ai-elements/` come from [AI Elements](https://github.com/vercel/ai-elements), and were changed.

> Copyright 2023 Vercel, Inc.
>
> Licensed under the Apache License, Version 2.0. The text is in [`LICENSE`](LICENSE).

### React Flow and Dagre

The Brain map and the rule diagrams in `apps/web/` draw their boxes and lines with [React Flow](https://github.com/xyflow/xyflow) (`@xyflow/react`). The Brain map places its boxes with [Dagre](https://github.com/dagrejs/dagre); a rule diagram is one column and needs no layout. npm installs both. Madison does not copy their code. Both are under the MIT licence.

> MIT License
>
> Copyright (c) 2019-2025 webkid GmbH (React Flow)
>
> Copyright (c) 2012-2014 Chris Pettitt (Dagre)
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

### claude-ads

Parts of the skills in `defaults/skills/` and of the platform files for Google and Meta adapt checks and rules from [claude-ads](https://github.com/AgriciDaniel/claude-ads), rewritten for Madison. `defaults/skills/README.md` lists them.

> MIT License
>
> Copyright (c) 2026 Daniel Agrici (AgriciDaniel)
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

### disposable-email-domains

`packages/core/madison/cloud/disposable-domains.json` is the list `disposable_email_blocklist.conf` of [disposable-email-domains](https://github.com/disposable-email-domains/disposable-email-domains) (commit c08bf2d2, 21 Dec 2026), sorted and in JSON. The hosted Madison's sign-up refuses these domains. The list is dedicated to the public domain under [CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/).

### lobe-icons

The signs in `docs/images/logos/meta.svg`, `claude.svg`, `codex.svg` and `gemini.svg` come from [lobe-icons](https://github.com/lobehub/lobe-icons), and were put on a white tile. The signs themselves are trademarks of their owners (see below).

> MIT License
>
> Copyright (c) 2023 LobeHub
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

## The container images

The images on GitHub's registry have Madison, Node.js, Debian packages and npm packages. Each one keeps its own licence: Debian's are in `/usr/share/doc` in the image, and those of the npm packages are in their folders below `/app`.

The agent image has OpenAI's Codex (`/usr/local/bin/codex` and `/usr/local/bin/codex-code-mode-host`, the version in `infra/docker/codex.json`), © OpenAI, under the [Apache License 2.0](https://github.com/openai/codex/blob/main/LICENSE). Its licence and its NOTICE are in `/usr/share/doc/codex` in the image. Madison runs Codex as OpenAI publishes it. OpenAI does not make or endorse Madison.

The agent image has Google's Gemini CLI (`/opt/gemini-cli`, the version in `infra/docker/gemini-cli.json`), © Google LLC, under the [Apache License 2.0](https://github.com/google-gemini/gemini-cli/blob/main/LICENSE). Its licence is in `/usr/share/doc/gemini-cli` in the image, and the notices of the code it bundles are in `/opt/gemini-cli/bundle/bundled/third_party`. Madison runs the Gemini CLI as Google publishes it on npm, without its optional parts. Google does not make or endorse Madison.

The images do not have Claude Code or the Claude Agent SDK. Those are © Anthropic PBC, all rights reserved, under [Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance). On the first start, your computer gets them from Anthropic (`infra/docker/install-claude-code.mjs`), and your use of them is under those terms. Madison runs Claude Code as Anthropic publishes it. Anthropic does not make or endorse Madison.

## Names, logos and icons

These are not under this repository's licence:

- The Zernio logo and mark (`apps/web/components/shell/ZernioLogo.tsx`, `apps/web/components/shell/MadisonMark.tsx`, `apps/landing/components/BrandMarks.tsx`) are trademarks of Zernio.
- The platform icons (`apps/web/public/platform-logos/`, `apps/web/libs/platform-icons.tsx`) are trademarks of their owners. Madison shows them only to say which platform something belongs to. Their owners do not endorse Madison.
- The signs of Google Ads, Meta, Claude, Codex and Gemini in the README (`docs/images/logos/`) are trademarks of their owners. The Google Ads sign comes from [vectorlogo.zone](https://www.vectorlogo.zone), the other four from lobe-icons (see above). Madison shows them only to say what it works with. Their owners do not endorse Madison.
- The Google "G" mark on the "Continue with Google" button of a hosted Madison (`apps/web/components/shell/CloudSignIn.tsx`) is a trademark of Google LLC, shown as Google's sign-in branding guidelines ask. Google does not endorse Madison.
- The marks of AI agents and model providers (`apps/web/public/agent-logos/`, shown by `apps/web/components/shell/AgentLogo.tsx`; `openai.svg` is the Blossom file of [OpenAI's brand page](https://openai.com/brand/), unchanged; `openrouter.svg` is from [Simple Icons](https://simpleicons.org), CC0) are trademarks of their owners. Madison shows them only to say which agent or provider something belongs to. Their owners do not endorse Madison.
