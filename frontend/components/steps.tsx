import type { InvoiceRow, TrackItem } from "@/lib/types";
import { cn } from "@/lib/cn";
import { shortDay } from "@/lib/format";

const words = (i: TrackItem) =>
  i.kind === "sent" ? `${i.label.replace(/ sent$/, "")} sent` : i.kind === "planned" ? `${i.label.replace(/ (planned|due)$/, "")} scheduled` : i.kind === "reply" ? "Customer replied" : i.kind === "end" ? "Referred to you if unanswered"
  : i.kind === "promise" ? (i.state === "MISSED" ? "Promised payment date missed" : i.state === "KEPT" ? "Promised payment received" : "Payment promised") : i.label;

/** What has happened and what comes next, in words. Hollow dots are still to come. */
export function Steps({ invoice }: { invoice: InvoiceRow }) {
  const list = invoice.track.filter((i) => i.kind !== "promise" || i.state !== "REPLACED").sort((a, b) => a.at.localeCompare(b.at));
  if (!list.length) return null;
  return (
    <ol>
      {list.map((i, k) => {
        const ahead = i.kind === "planned" || i.kind === "end" || (i.kind === "promise" && i.state === "ACTIVE");
        return (
          <li key={k} className="relative flex items-baseline gap-3 pb-2.5 pl-6 last:pb-0">
            {k < list.length - 1 && <i aria-hidden className="absolute top-3 -bottom-2 left-[4.5px] w-px bg-[#c3cfd4]" />}
            <i aria-hidden className={cn("absolute top-[6px] left-0 size-2.5 rounded-full border-2", ahead ? "border-[#8fa3ab] bg-white" : "border-petrol bg-petrol")} />
            <span className={cn(ahead && "text-mute")}>{words(i)}</span><time className="ml-auto text-mute">{shortDay(i.at)}</time>
          </li>
        );
      })}
    </ol>
  );
}
