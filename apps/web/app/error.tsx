'use client';

import { BrokenPage } from '@/components/shell/ProblemPage';
import { SignInFrame } from '@/components/shell/SignInFrame';

/** A page outside the app's shell broke, or the shell itself (its layout reads the person and the workspace). */
export default function RootError({ error }: { error: Error & { digest?: string } }) {
  return (
    <SignInFrame page="error">
      <BrokenPage error={error} />
    </SignInFrame>
  );
}
