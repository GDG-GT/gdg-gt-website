import { useContext, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { NavigationSafetyContext } from "@/contexts/NavigationSafetyContext";
export default function GeorgiaTechSsoOption({
  purpose = "login",
  slug,
  returnTo = "/admin",
  link = false,
  disabled = false,
  onRedirecting,
  available: knownAvailable,
}: {
  available?: boolean;
  purpose?: "login" | "form";
  slug?: string;
  returnTo?: "/admin" | "/admin/scanner";
  link?: boolean;
  disabled?: boolean;
  onRedirecting?: (value: boolean) => void;
}) {
  const [available, setAvailable] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const safety = useContext(NavigationSafetyContext);
  useEffect(() => {
    if (knownAvailable !== undefined) {
      setAvailable(knownAvailable);
      return;
    }
    let live = true;
    void api<{ available: boolean }>(
      "/sso/options" +
        (purpose === "form" ? "?form=" + encodeURIComponent(slug || "") : ""),
      {},
    )
      .then((r) => {
        if (live) setAvailable(r.available);
      })
      .catch(() => {
        if (live) setAvailable(false);
      });
    return () => {
      live = false;
    };
  }, [purpose, slug, knownAvailable]);
  const start = () => {
    const run = () => {
      setBusy(true);
      setError("");
      onRedirecting?.(true);
      void api<{ url: string }>("/sso/start", {
        method: "POST",
        ...(link ? { protected: true } : {}),
        body:
          purpose === "form"
            ? { purpose: "form", slug }
            : { purpose: "workspace", returnTo, link },
      })
        .then((r) => {
          const u = new URL(r.url);
          if (u.protocol !== "https:" || !u.hostname.endsWith(".supabase.co"))
            throw Error("Sign-in returned an unexpected destination.");
          window.location.assign(u.href);
        })
        .catch((e) => {
          setError(
            e instanceof Error
              ? e.message
              : "Sign-in could not start. Try again.",
          );
          setBusy(false);
          onRedirecting?.(false);
        });
    };
    if (safety) safety.request(run);
    else run();
  };
  if (!available && !error) return null;
  return (
    <div className="space-y-2">
      <Button
        type="button"
        variant="outline"
        disabled={disabled || busy || !available}
        onClick={start}
        className="h-auto min-h-11 w-full whitespace-normal py-3"
      >
        {busy
          ? "Opening Georgia Tech sign-in…"
          : link
            ? "Connect Georgia Tech sign-in"
            : purpose === "form"
              ? "Verify with Georgia Tech"
              : "Sign in with Georgia Tech"}
      </Button>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
