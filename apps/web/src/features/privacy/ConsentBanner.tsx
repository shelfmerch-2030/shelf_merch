import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { readConsentChoice, subscribeConsentChoice } from "@/lib/consentChoice";
import { useConsentDraft } from "./useConsentDraft";
import "./measurement-consent.css";

export function ConsentBanner() {
  const panelRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(() => readConsentChoice() === null);
  const [managing, setManaging] = useState(false);
  const { draft, setDraft, acceptAll, rejectOptional, saveDraft } = useConsentDraft();

  useEffect(() => {
    return subscribeConsentChoice(() => {
      if (readConsentChoice() === null) setVisible(true);
    });
  }, []);

  useEffect(() => {
    if (!visible) return;
    const panel = panelRef.current;
    if (!panel) return;
    const previousFocus = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    const background = [...document.body.children]
      .filter(
        (element): element is HTMLElement =>
          element instanceof HTMLElement && !element.classList.contains("consent-overlay"),
      )
      .map((element) => ({ element, inert: element.inert }));
    background.forEach(({ element }) => {
      element.inert = true;
    });
    document.body.style.overflow = "hidden";
    panel.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setVisible(false);
        setManaging(false);
      }
      if (event.key !== "Tab") return;
      const controls = [
        ...panel.querySelectorAll<HTMLElement>(
          "button:not([disabled]), a[href], input:not([disabled])",
        ),
      ];
      const first = controls[0];
      const last = controls.at(-1);
      if (!first || !last) return;
      if (
        event.shiftKey &&
        (document.activeElement === first || document.activeElement === panel)
      ) {
        event.preventDefault();
        last.focus();
      } else if (
        !event.shiftKey &&
        (document.activeElement === last || document.activeElement === panel)
      ) {
        event.preventDefault();
        first.focus();
      }
    };
    panel.addEventListener("keydown", onKeyDown);
    return () => {
      panel.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
      background.forEach(({ element, inert }) => {
        element.inert = inert;
      });
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, [visible]);

  useEffect(() => {
    const open = () => {
      setManaging(true);
      setVisible(true);
      panelRef.current?.querySelector("button")?.focus();
    };
    window.addEventListener("shelfmerch:open-consent", open);
    return () => window.removeEventListener("shelfmerch:open-consent", open);
  }, []);

  useEffect(() => {
    if (visible && managing) {
      panelRef.current?.querySelector("fieldset")?.scrollIntoView?.({ block: "nearest" });
    }
  }, [visible, managing]);

  if (!visible) return null;

  function closeAfterChoice(save: () => void) {
    save();
    setVisible(false);
    setManaging(false);
  }

  return createPortal(
    <div className="consent-overlay">
      <div
        ref={panelRef}
        className="consent-banner"
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        aria-labelledby="consent-banner-title"
        aria-describedby="consent-banner-copy"
      >
        <button
          className="consent-banner__close"
          type="button"
          aria-label="Close cookie preferences"
          onClick={() => {
            setVisible(false);
            setManaging(false);
          }}
        >
          <X size={20} aria-hidden="true" />
        </button>
        <div className="consent-banner__inner">
          <div className="consent-banner__copy">
            <h2 id="consent-banner-title">Your Privacy Choices</h2>
            <p id="consent-banner-copy">
              ShelfMerch uses essential cookies to keep this website working. With your permission,
              we also use cookies to improve your experience, measure site performance and analyze
              traffic. We may share information about how you use our site with our social media,
              advertising and analytics partners based on your choices.{" "}
              <a href="/privacy#cookie-preferences">Privacy Policy</a>
            </p>
          </div>
          <div className="consent-banner__controls">
            <div className="consent-banner__actions">
              <button type="button" onClick={() => closeAfterChoice(acceptAll)}>
                Accept Cookies
              </button>
              <button type="button" onClick={() => closeAfterChoice(rejectOptional)}>
                Reject All
              </button>
            </div>
            <div className="consent-banner__links">
              <button
                type="button"
                onClick={() => setManaging((open) => !open)}
                aria-expanded={managing}
              >
                Cookie Settings
              </button>
            </div>
          </div>
          {managing ? (
            <fieldset className="consent-banner__prefs">
              <legend>Optional measurement</legend>
              <label>
                <input type="checkbox" checked disabled /> Essential, always on
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={draft.analytics}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, analytics: event.target.checked }))
                  }
                />
                Analytics, Google Analytics 4
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={draft.advertising}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, advertising: event.target.checked }))
                  }
                />
                Advertising with Meta and, if enabled, OpenAI. The OpenAI pixel hashes recognizable
                form details like names, emails and phone numbers in your browser. OpenAI does not
                provide a supported way to turn that hashing off.
              </label>
              <button type="button" onClick={() => closeAfterChoice(saveDraft)}>
                Save preferences
              </button>
            </fieldset>
          ) : null}
          <div className="consent-banner__brand">
            Powered by{" "}
            <img src="/images/logo/shelfmerch-wordmark.png" alt="ShelfMerch" width="86" />
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
