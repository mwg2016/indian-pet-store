import type { ReactNode } from "react";
import { Link, useParams } from "react-router";
import { Spinner } from "../components/bits";
import { Band, displayH1, NoticeBand, pill, textLink } from "../components/TrackKit";
import { prettyPhone, useStoreData, whatsappLink } from "../config";
import { useDocumentMeta } from "../hooks";
import { POLICY_TITLES } from "../types";

/* Policy, contact and 404 pages have no artboard of their own: they reuse the Track page's language
   (coloured bands with Shrikhand headlines, pill buttons, mist cards, green text links). */

function Loading() {
  return (
    <div className="gutter py-16">
      <Spinner />
    </div>
  );
}

export function PolicyPage() {
  const { slug = "" } = useParams();
  const { config, loading } = useStoreData();
  const text = config?.policies?.[slug];
  const title = POLICY_TITLES[slug] ?? slug.replace(/[-_]/g, " ");
  useDocumentMeta(text ? title : null);

  if (loading && !config) return <Loading />;
  if (!text) {
    return (
      <NoticeBand
        tone="pink"
        title="Page not found"
        actions={
          <Link to="/" className={pill.ink}>
            Go home
          </Link>
        }
      >
        We don't have a page called “{title}”.
      </NoticeBand>
    );
  }
  const others = Object.keys(config?.policies ?? {}).filter((k) => k !== slug && config?.policies[k]);
  return (
    <>
      <Band tone="pink">
        <div>
          <h1 className={`${displayH1} first-letter:uppercase`}>{title}</h1>
          {config?.policy_version && <p className="mt-2.5 mb-0 text-[16px] text-ink-soft">Last updated {config.policy_version}</p>}
        </div>
      </Band>
      <section className="gutter pt-2 pb-[72px]">
        <div className="shell flex flex-wrap items-start gap-x-[72px] gap-y-10">
          <article className="flex min-w-0 max-w-[760px] flex-[1_1_520px] flex-col gap-4 border-t border-line pt-8 text-[16px] leading-relaxed text-ink-soft">
            {/* Plain text only: paragraphs split on blank lines, single newlines kept. */}
            {text.split(/\n\s*\n/).map((para, i) => (
              <p key={i} className="m-0 whitespace-pre-line">
                {para.trim()}
              </p>
            ))}
          </article>
          {others.length > 0 && (
            <nav className="flex min-w-0 flex-[0_1_320px] flex-col items-start rounded-[6px] bg-mist px-7 py-6" aria-label="Other policies">
              <h2 className="m-0 mb-1 text-[17px] font-semibold">Other policies</h2>
              {others.map((k) => (
                <Link key={k} to={`/policies/${k}`} className={`${textLink} py-2`}>
                  {POLICY_TITLES[k] ?? k}
                </Link>
              ))}
            </nav>
          )}
        </div>
      </section>
    </>
  );
}

function Tile({ title, tone = "mist", children }: { title: string; tone?: "mist" | "pink"; children: ReactNode }) {
  return (
    <div className={`flex min-w-0 flex-col items-start gap-1.5 rounded-[6px] px-[clamp(18px,2.4vw,30px)] py-7 text-[15px] ${tone === "pink" ? "bg-green-soft" : "bg-mist"}`}>
      <h2 className="m-0 mb-1 text-[20px] leading-tight font-semibold">{title}</h2>
      {children}
    </div>
  );
}

export function ContactPage() {
  const { config, loading } = useStoreData();
  useDocumentMeta("Contact us");
  if (loading && !config) return <Loading />;
  const s = config?.store;
  const wa = whatsappLink(s?.whatsapp_number, "Hi! I have a question.");
  return (
    <>
      <Band tone="green">
        <div>
          <h1 className={displayH1}>Contact us</h1>
          <p className="mt-2.5 mb-0 text-[16px] text-ink-soft">We're happy to help with orders, products and delivery.</p>
        </div>
      </Band>
      <section className="gutter pt-2 pb-[72px]">
        <div className="shell flex flex-col gap-8">
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(260px,100%),1fr))] gap-[18px]">
            {wa && (
              <Tile title="WhatsApp" tone="pink">
                <span>{prettyPhone(s?.whatsapp_number)}</span>
                <a href={wa} target="_blank" rel="noopener noreferrer" className={`${pill.ink} mt-3`}>
                  Start a chat
                </a>
              </Tile>
            )}
            {s?.phone && (
              <Tile title="Call us">
                <span>{prettyPhone(s.phone)}</span>
                {s.support_hours && <span className="text-[15px] text-muted">{s.support_hours}</span>}
                <a href={`tel:${s.phone}`} className={`${pill.outline} mt-3`}>
                  Call {prettyPhone(s.phone)}
                </a>
              </Tile>
            )}
            {s?.email && (
              <Tile title="Email">
                <a href={`mailto:${s.email}`} className={`${textLink} break-all py-1.5`}>
                  {s.email}
                </a>
              </Tile>
            )}
            {s?.address && (
              <Tile title="Visit the shop">
                <address className="whitespace-pre-line not-italic">{s.address}</address>
                {s.support_hours && <span className="text-[15px] text-muted">Open {s.support_hours}</span>}
              </Tile>
            )}
          </div>
          <p className="m-0 text-ink-soft">
            Looking for an order?{" "}
            <Link to="/account" className={textLink}>
              Track your orders
            </Link>
            .
          </p>
        </div>
      </section>
    </>
  );
}

export function NotFoundPage() {
  useDocumentMeta("Page not found");
  return (
    <Band tone="pink" tall>
      <div className="flex flex-col items-start gap-4">
        <h1 className={displayH1}>We couldn’t find that page</h1>
        <p className="m-0 max-w-[640px] text-[16px] text-ink-soft">The link may be broken or the page may have moved.</p>
        <div className="mt-3 flex flex-wrap gap-3">
          <Link to="/" className={pill.ink}>
            Go home
          </Link>
          <Link to="/shop" className={pill.outline}>
            Browse products
          </Link>
        </div>
      </div>
    </Band>
  );
}
