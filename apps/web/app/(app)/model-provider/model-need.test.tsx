// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface PanelProps {
  open: boolean;
  only: string | null;
  onClose: () => void;
  onReady: () => void;
  confirmClose: () => boolean;
}
const h = vi.hoisted(() => ({ panel: null as unknown as PanelProps }));
vi.mock('./ModelPanel', () => ({
  ModelPanel: (props: PanelProps) => {
    h.panel = props;
    return null;
  },
}));

import { ModelNeedProvider, NoModelGiven, useModelNeed } from './model-need';

const refusal = (details?: unknown) => Object.assign(new Error('Madison needs a model first.'), { details });
const needed = (provider: string | null = null) => refusal({ reason: 'model_needed', provider });

let need: ReturnType<typeof useModelNeed>;
function Asker() {
  need = useModelNeed();
  return null;
}
const show = () => {
  const at = (shown: boolean) => <ModelNeedProvider>{shown ? <Asker /> : null}</ModelNeedProvider>;
  const { rerender } = render(at(true));
  return { leave: () => rerender(at(false)) };
};
const work = vi.fn<() => Promise<string>>();
/** Starts the work, and follows how it ends. */
const start = async () => {
  const ended = vi.fn();
  await act(async () => {
    void need.withModel(work).then(ended, ended);
  });
  return ended;
};

beforeEach(() => {
  work.mockReset().mockResolvedValue('done');
});
afterEach(cleanup);

describe('work that needs a model', () => {
  it('opens no panel for work that goes through, or that is refused for another reason', async () => {
    show();
    expect(await start()).toHaveBeenCalledWith('done');
    const other = refusal({ reason: 'busy' });
    work.mockRejectedValueOnce(other);
    expect(await start()).toHaveBeenCalledWith(other);
    expect(h.panel.open).toBe(false);
  });

  it('asks for the model, and runs once more when one came', async () => {
    show();
    work.mockRejectedValueOnce(needed());
    const ended = await start();
    expect(h.panel).toMatchObject({ open: true, only: null });
    expect(ended).not.toHaveBeenCalled();
    await act(async () => h.panel.onReady());
    expect(h.panel.open).toBe(false);
    expect(ended).toHaveBeenCalledWith('done');
    expect(work).toHaveBeenCalledTimes(2);
  });

  it('asks for the key of the provider that a chat keeps', async () => {
    show();
    work.mockRejectedValueOnce(needed('codex'));
    await start();
    expect(h.panel).toMatchObject({ open: true, only: 'codex' });
  });

  it('starts nothing when the person closes the panel', async () => {
    show();
    work.mockRejectedValueOnce(needed());
    const ended = await start();
    await act(async () => h.panel.onClose());
    expect(h.panel.open).toBe(false);
    expect(ended.mock.calls[0][0]).toBeInstanceOf(NoModelGiven);
    expect(work).toHaveBeenCalledOnce();
  });

  it('opens nothing for a refusal that comes after the page is gone', async () => {
    const page = show();
    let refuse = (_: Error) => {};
    work.mockReturnValueOnce(new Promise<string>((_, reject) => (refuse = reject)));
    const ended = await start();
    page.leave();
    const late = needed();
    await act(async () => refuse(late));
    expect(h.panel.open).toBe(false);
    expect(ended).toHaveBeenCalledWith(late);
  });

  it('starts nothing once the page that asked is gone: its panel goes too', async () => {
    const page = show();
    work.mockRejectedValueOnce(needed());
    const ended = await start();
    const { onReady } = h.panel;
    await act(async () => page.leave());
    expect(h.panel.open).toBe(false);
    // Its button does not wait for ever, and a model that comes too late starts nothing.
    expect(ended.mock.calls[0][0]).toBeInstanceOf(NoModelGiven);
    await act(async () => onReady());
    expect(work).toHaveBeenCalledOnce();
  });

  it('asks once for two parts of a page that wait for a model, and both go on', async () => {
    show();
    work.mockRejectedValueOnce(needed()).mockRejectedValueOnce(needed());
    const [first, second] = [await start(), await start()];
    await act(async () => h.panel.onReady());
    expect(h.panel.open).toBe(false);
    for (const ended of [first, second]) expect(ended).toHaveBeenCalledExactlyOnceWith('done');
    work.mockRejectedValueOnce(needed()).mockRejectedValueOnce(needed());
    const [third, fourth] = [await start(), await start()];
    await act(async () => h.panel.onClose());
    for (const ended of [third, fourth]) expect(ended.mock.calls[0][0]).toBeInstanceOf(NoModelGiven);
  });

  it('gives a form under it back when its drawer is closed with the X', async () => {
    show();
    work.mockRejectedValueOnce(needed());
    const ended = await start();
    let closes: boolean | undefined;
    await act(async () => void (closes = h.panel.confirmClose()));
    expect(closes).toBe(false);
    expect(h.panel.open).toBe(false);
    expect(ended.mock.calls[0][0]).toBeInstanceOf(NoModelGiven);
  });

  it('does not ask in a circle: a second refusal is an error', async () => {
    show();
    work.mockRejectedValue(needed());
    const ended = await start();
    await act(async () => h.panel.onReady());
    expect(h.panel.open).toBe(false);
    expect(ended.mock.calls[0][0]).toMatchObject({ message: 'Madison needs a model first.' });
    expect(work).toHaveBeenCalledTimes(2);
  });
});
