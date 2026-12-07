"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { brand } from "@/brand";
import { canvasBlob, CARD_H, CARD_W, drawCard } from "@/lib/share-card";
import { fileName, postUrl, type ShareCard } from "@/lib/share";
import { Btn, Toggle } from "../ui";

const USD_KEY = `${brand.storagePrefix}.share.usd`;

function readShowUsd(): boolean {
  try {
    return localStorage.getItem(USD_KEY) !== "0";
  } catch {
    return true;
  }
}

/**
 * The card preview and its three actions: copy the image, download it, or open a post on X. The image is drawn
 * in the browser and never uploaded; on X the trader attaches it to the post.
 */
export function ShareDialog({ card, onClose }: { card: ShareCard; onClose: () => void }) {
  const [showUsd, setShowUsd] = useState(readShowUsd);
  const [img, setImg] = useState<{ url: string; blob: Blob } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const blob = useRef<Promise<Blob> | null>(null);

  useEffect(() => {
    let live = true;
    let url: string | null = null;
    setImg(null);
    const p = drawCard(card, showUsd).then(canvasBlob);
    blob.current = p;
    p.then((b) => {
      if (!live) return;
      url = URL.createObjectURL(b);
      setImg({ url, blob: b });
    }).catch(() => live && setNote("Could not draw the card."));
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [card, showUsd]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", key);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  const setUsd = (v: boolean) => {
    setShowUsd(v);
    try {
      localStorage.setItem(USD_KEY, v ? "1" : "0");
    } catch {
      // Without storage the choice lasts for this card only.
    }
  };

  // Safari wants the clipboard write started inside the click, with the image still a promise.
  const copy = async (quiet = false) => {
    if (!blob.current) return false;
    try {
      if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) throw new Error("unsupported");
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob.current })]);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      if (!quiet) setNote(null);
      return true;
    } catch {
      if (!quiet) setNote("This browser cannot copy images. Download the PNG instead.");
      return false;
    }
  };

  const download = () => {
    if (!img) return;
    const a = document.createElement("a");
    a.href = img.url;
    a.download = fileName(card);
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const post = () => {
    copy(true).then((ok) => setNote(ok ? "Image copied. Paste it into the post." : "Download the image and attach it to the post."));
  };

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex flex-col justify-end bg-bg/75 md:items-center md:justify-center md:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Share"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="slip-in flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-md border-t border-line-strong bg-panel pb-[env(safe-area-inset-bottom)] md:max-w-[720px] md:rounded-sm md:border md:pb-0">
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-line pl-4">
          <span className="text-[13px] font-medium">Share</span>
          <button onClick={onClose} className="flex h-12 w-12 items-center justify-center text-muted transition-colors hover:text-text" aria-label="Close">
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
              <path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
          <div className="relative w-full overflow-hidden rounded-xs border border-line bg-bg" style={{ aspectRatio: `${CARD_W} / ${CARD_H}` }}>
            {img ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={img.url} alt="P&L card" width={CARD_W} height={CARD_H} className="block h-full w-full" />
            ) : (
              <div className="flex h-full items-center justify-center text-[12px] text-faint">Drawing the card</div>
            )}
          </div>
          <div className="mt-4 flex items-center justify-between gap-4">
            <div className="flex items-center gap-2.5 text-[12.5px] text-text">
              <Toggle on={showUsd} onChange={setUsd} label="Show P&L in USD" />
              <span className="cursor-pointer select-none" onClick={() => setUsd(!showUsd)}>
                Show P&amp;L in USD
              </span>
            </div>
            <span className="text-right text-[11px] text-faint">No address, balance or size on the card.</span>
          </div>
          <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-3">
            <Btn size="lg" onClick={() => copy()} disabled={!img}>
              {copied ? "Copied" : "Copy image"}
            </Btn>
            <Btn size="lg" onClick={download} disabled={!img}>
              Download PNG
            </Btn>
            <a
              href={postUrl(card, showUsd)}
              target="_blank"
              rel="noreferrer"
              onClick={post}
              className="flex h-10 items-center justify-center whitespace-nowrap rounded-sm bg-text px-4 text-[13px] font-medium text-bg transition hover:bg-[#f6f3ed] max-md:min-h-11"
            >
              Post on X
            </a>
          </div>
          {note && <p className="mt-3 text-[11.5px] text-muted">{note}</p>}
        </div>
      </div>
    </div>,
    document.body,
  );
}
