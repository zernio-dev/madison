import { ChatLink } from '@/components/ChatLink';
import { CHAT_ON } from '@/lib/crisp';
import { GITHUB_URL, PRIVACY_URL, SELF_HOSTING_URL, ZERNIO_URL } from '@/lib/links';

const LINKS = [
  { label: 'GitHub', href: GITHUB_URL },
  { label: 'Self-hosting guide', href: SELF_HOSTING_URL },
  { label: 'Zernio', href: ZERNIO_URL },
  { label: 'Privacy', href: PRIVACY_URL },
  { label: 'Terms', href: `${ZERNIO_URL}/tos` },
];

/** The build puts the key in place of its name, so that a build with no key drops this import and all that it brings. */
async function Cookies() {
  if (!process.env.NEXT_PUBLIC_ZERNIO_TRACKING_KEY) return null;
  const { Tracking } = await import('@/components/Tracking');
  return <Tracking siteKey={process.env.NEXT_PUBLIC_ZERNIO_TRACKING_KEY} />;
}

export function Footer() {
  const items = LINKS.map((link) => (
    <li key={link.label}>
      <a href={link.href}>{link.label}</a>
    </li>
  ));
  if (process.env.NEXT_PUBLIC_ZERNIO_TRACKING_KEY) {
    items.push(
      <li key="Cookies">
        <Cookies />
      </li>,
    );
  }
  return (
    <footer className="footer dark">
      <div className="footer__inner container">
        <p className="footer__copy">© {new Date().getFullYear()} Zernio</p>
        <ul className="footer__links">
          {CHAT_ON ? (
            <li>
              <ChatLink />
            </li>
          ) : null}
          {items}
        </ul>
      </div>
    </footer>
  );
}
