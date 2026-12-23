import { ChatLink } from '@/components/ChatLink';
import { CHAT_ON } from '@/lib/crisp';
import { GITHUB_URL, SELF_HOSTING_URL, ZERNIO_URL } from '@/lib/links';

const LINKS = [
  { label: 'GitHub', href: GITHUB_URL },
  { label: 'Self-hosting guide', href: SELF_HOSTING_URL },
  { label: 'Zernio', href: ZERNIO_URL },
  { label: 'Privacy', href: `${ZERNIO_URL}/privacy-policy` },
  { label: 'Terms', href: `${ZERNIO_URL}/tos` },
];

export function Footer() {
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
          {LINKS.map((link) => (
            <li key={link.label}>
              <a href={link.href}>{link.label}</a>
            </li>
          ))}
        </ul>
      </div>
    </footer>
  );
}
