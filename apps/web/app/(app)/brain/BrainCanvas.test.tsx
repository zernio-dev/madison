// @vitest-environment jsdom
import { beforeAll, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { liveAssetFile } from './brain-assets';
import { buildBrainMap } from './brain-graph';
import { BrainCanvas } from './BrainCanvas';
import { NOW, TEST_BRAIN } from './test-brain';

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

it('draws an image node with its preview, and no other node', () => {
  const map = buildBrainMap({ brain: TEST_BRAIN, now: NOW });
  const { container } = render(
    <BrainCanvas map={map} fileOf={liveAssetFile} emphasis={null} selected={null} focus={null} onSelect={vi.fn()} />,
  );
  expect(container.querySelectorAll('.react-flow__node')).toHaveLength(map.nodes.length);
  expect([...container.querySelectorAll('img')].map((image) => image.getAttribute('src'))).toEqual([
    '/api/brain/asset?path=assets%2Fbrand%2Fold-logo.svg',
  ]);
});
