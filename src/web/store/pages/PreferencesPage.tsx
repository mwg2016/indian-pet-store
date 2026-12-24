import { Link, useSearchParams } from "react-router";
import { ApiError, storeApi } from "../../lib/api";
import { ErrorState, Spinner } from "../components/bits";
import { displayH1, NoticeBand, pill, PrefsCard, textLink } from "../components/TrackKit";
import { useStoreData, whatsappLink } from "../config";
import { useDocumentMeta, useFetch } from "../hooks";
import type { Consents } from "../types";

/** The link customers get on WhatsApp: the design's "WhatsApp preferences" card, on its own. */
export default function PreferencesPage() {
  useDocumentMeta("Message preferences");
  const [params] = useSearchParams();
  const t = params.get("t");
  const { config } = useStoreData();
  const { data, error, loading, reload } = useFetch(`prefs:${t}`, () => storeApi.get<{ first_name: string; consents: Consents }>("/preferences", { t }));

  if (loading && !data)
    return (
      <div className="gutter py-16">
        <Spinner />
      </div>
    );
  if (error) {
    if (error instanceof ApiError && error.status === 401)
      return (
        <NoticeBand
          title="This link has expired"
          actions={
            <Link to="/account" className={pill.pink}>
              Verify my phone number
            </Link>
          }
        >
          Open the preferences link from a recent WhatsApp message, or verify your phone number to choose which messages you get.
        </NoticeBand>
      );
    return (
      <div className="gutter py-10">
        <ErrorState error={error} onRetry={reload} />
      </div>
    );
  }
  if (!data) return null;
  const wa = whatsappLink(config?.store.whatsapp_number, "Hi! I have a question about my messages.");

  return (
    <section className="gutter pt-12 pb-[72px]">
      <div className="shell flex flex-wrap items-start gap-x-[72px] gap-y-10">
        <div className="flex min-w-0 flex-[1_1_480px] flex-col items-start gap-4">
          <h1 className={displayH1}>Hi {data.first_name}!</h1>
          <p className="m-0 max-w-[560px] text-[16px] text-ink-soft">
            Choose which WhatsApp messages you'd like from {config?.store.name ?? "us"}. Your order page always shows the latest status, whatever you pick here.
          </p>
          <div className="mt-2 flex flex-wrap gap-x-6 gap-y-1">
            <Link to="/account" className={`${textLink} py-2`}>
              Track an order
            </Link>
            {wa && (
              <a href={wa} target="_blank" rel="noopener noreferrer" className={`${textLink} py-2`}>
                Message the shop
              </a>
            )}
          </div>
        </div>
        <PrefsCard initial={data.consents} token={t} />
      </div>
    </section>
  );
}
