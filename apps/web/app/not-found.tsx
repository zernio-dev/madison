import type { Metadata } from 'next';

import { MissingPage } from '@/components/shell/ProblemPage';
import { SignInFrame } from '@/components/shell/SignInFrame';

export const metadata: Metadata = { title: 'Not found' };

export default function RootNotFound() {
  return (
    <SignInFrame page="not-found">
      <MissingPage />
    </SignInFrame>
  );
}
