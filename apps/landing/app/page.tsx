import { BuiltOnZernio } from '@/components/BuiltOnZernio';
import { Features } from '@/components/Features';
import { FinalCta } from '@/components/FinalCta';
import { Footer } from '@/components/Footer';
import { Hero } from '@/components/Hero';
import { RunIt } from '@/components/RunIt';

export default function Home() {
  return (
    <>
      <Hero />
      <main className="light">
        <Features />
        <BuiltOnZernio />
        <RunIt />
        <FinalCta />
      </main>
      <Footer />
    </>
  );
}
