import { CatWordmark } from '@/components/CatWordmark';
import { ZernioButton } from '@/components/ui';
import { ZERNIO_URL } from '@/lib/links';

/** The closing line with the way into the cloud, and the large wordmark that closes the page. */
export function FinalCta() {
  return (
    <section className="final" aria-labelledby="final-title">
      <div className="final__content">
        <h2 id="final-title" className="final__title">
          The open-source agent <br className="final__break" />
          for paid media
        </h2>
        <ZernioButton />
        <a href={ZERNIO_URL} className="final__powered">
          <img src="/brand/powered-by-zernio.svg" alt="Powered by Zernio" width={140} height={16} />
        </a>
      </div>
      <CatWordmark className="final__wordmark" />
    </section>
  );
}
