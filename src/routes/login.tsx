import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Button, Card, Field, Input } from "@/components/ui";
import { useStore } from "@/lib/store";

export const Route = createFileRoute("/login")({
  head: () => ({
    meta: [
      { title: "Staff Login — Mobile Store ERP & POS" },
      { name: "description", content: "Fast counter login with PIN or employee credentials" },
    ],
  }),
  component: LoginPage,
});

type LoginMode = "pin" | "credentials";

export function LoginPage() {
  const { refreshFromBackend } = useStore();
  const [shop, setShop] = useState({ name: "", logoUrl: "" });
  const navigate = useNavigate();
  const [mode, setMode] = useState<LoginMode>("pin");
  const [pin, setPin] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [setupRequired, setSetupRequired] = useState(false);
  const [setupChecked, setSetupChecked] = useState(false);
  const [ownerName, setOwnerName] = useState("");
  const [ownerEmail, setOwnerEmail] = useState("");
  const [ownerPassword, setOwnerPassword] = useState("");
  const [ownerPin, setOwnerPin] = useState("");

  useEffect(() => {
    fetch("/api/auth/setup-status")
      .then((res) => res.json())
      .then((data) => {
        setSetupRequired(Boolean(data.setupRequired));
        setShop({ name: data.shopName || "", logoUrl: data.logoUrl || "" });
      })
      .catch(() => setError("Unable to check initial setup. Please refresh."))
      .finally(() => setSetupChecked(true));
  }, []);

  const handlePinDigit = (digit: string) => {
    if (pin.length < 4) {
      const next = pin + digit;
      setPin(next);
      if (next.length === 4) {
        submitPinLogin(next);
      }
    }
  };

  const handlePinClear = () => {
    setPin("");
    setError("");
  };

  const handlePinBackspace = () => {
    setPin((prev) => prev.slice(0, -1));
    setError("");
  };

  const submitPinLogin = async (pinValue: string) => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: pinValue }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Incorrect PIN. Try default: 1234");
        setPin("");
        setLoading(false);
        return;
      }
      localStorage.setItem("erp_user", JSON.stringify(data.user));
      await refreshFromBackend();
      navigate({ to: "/pos" });
    } catch {
      setError("Server connection error");
    } finally {
      setLoading(false);
    }
  };

  const handleCredentialsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) return;
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier: email.trim(), password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Invalid email or password");
        setLoading(false);
        return;
      }
      localStorage.setItem("erp_user", JSON.stringify(data.user));
      await refreshFromBackend();
      navigate({ to: data.user.role === "SALES" ? "/pos" : "/" });
    } catch {
      setError("Server connection error");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center p-4 bg-radial from-primary/5 via-background to-background">
      <div className="w-full max-w-md space-y-4">
        {/* Brand Header */}
        <div className="text-center space-y-2">
          {shop.logoUrl && (
            <img
              src={shop.logoUrl}
              alt={shop.name || "Shop logo"}
              className="inline-block size-16 rounded-2xl object-contain bg-black shadow-lg shadow-primary/25 border border-border/40 p-1"
            />
          )}
          <h1 className="text-xl font-bold tracking-tight text-foreground">
            {shop.name || "Mobile Shop ERP"}
          </h1>
          <p className="text-xs text-muted-foreground uppercase tracking-widest font-medium">
            POS & ERP · Branch 01
          </p>
        </div>

        {/* Login Box */}
        <Card className="p-6 glass-strong shadow-2xl border-border/80">
  
          {setupRequired ? (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setLoading(true);
                setError("");
                try {
                  const res = await fetch("/api/auth/first-owner", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      name: ownerName,
                      email: ownerEmail,
                      password: ownerPassword,
                      pin: ownerPin,
                    }),
                  });
                  const data = await res.json();
                  if (!res.ok) {
                    setError(data.error || "Owner setup failed");
                    return;
                  }
                  localStorage.setItem("erp_user", JSON.stringify(data.user));
                  await refreshFromBackend();
                  navigate({ to: "/" });
                } catch {
                  setError("Server connection error");
                } finally {
                  setLoading(false);
                }
              }}
              className="space-y-3.5"
            >
              <div className="text-center mb-4">
                <h2 className="text-lg font-bold">First-Time Owner Setup</h2>
                <p className="text-xs text-muted-foreground mt-1">
                  Create your owner account to get started.
                </p>
              </div>

              <Field label="Owner Name">
                <Input required minLength={2} value={ownerName}
                  onChange={(e) => setOwnerName(e.target.value)}
                  placeholder="Enter owner name" />
              </Field>

              <Field label="Email">
                <Input required type="email" value={ownerEmail}
                  onChange={(e) => setOwnerEmail(e.target.value)}
                  placeholder="owner@example.com" />
              </Field>

              <Field label="Password (minimum 8 characters)">
                <Input required minLength={8} type="password" value={ownerPassword}
                  onChange={(e) => setOwnerPassword(e.target.value)}
                  placeholder="Create a secure password" />
              </Field>

              <Field label="Admin PIN (4 digits)">
                <Input required type="password" inputMode="numeric"
                  pattern="[0-9]{4}" maxLength={4} minLength={4}
                  value={ownerPin}
                  onChange={(e) => setOwnerPin(e.target.value.replace(/\\D/g, "").slice(0, 4))}
                  placeholder="Create 4-digit PIN" />
              </Field>

              <Button type="submit" size="lg" className="w-full font-bold mt-2"
                disabled={loading || !setupChecked}>
                {loading ? "Creating Owner..." : "Create Owner Account"}
              </Button>
            </form>
          ) : (
            <>
        {/* Mode Switcher Tabs */}
          <div className="grid grid-cols-2 rounded-lg bg-muted p-1 text-xs font-semibold mb-5">
            <button
              type="button"
              onClick={() => {
                setMode("pin");
                setError("");
              }}
              className={`rounded-md py-1.5 transition-all ${
                mode === "pin"
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              ⚡ Quick PIN
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("credentials");
                setError("");
              }}
              className={`rounded-md py-1.5 transition-all ${
                mode === "credentials"
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              👤 Email / Password
            </button>
          </div>

          {error && (
            <div className="mb-4 rounded-lg bg-destructive/10 border border-destructive/20 p-2.5 text-center text-xs font-semibold text-destructive animate-shake">
              ⚠ {error}
            </div>
          )}

          {mode === "pin" ? (
            <div className="space-y-4">
              <div className="text-center space-y-1">
                <div className="text-xs text-muted-foreground font-medium">
                  Enter 4-digit staff PIN (Default: <strong className="text-foreground">1234</strong>)
                </div>
                {/* 4 PIN Dots */}
                <div className="flex justify-center gap-3 py-2">
                  {[0, 1, 2, 3].map((idx) => (
                    <div
                      key={idx}
                      className={`size-3.5 rounded-full border transition-all duration-200 ${
                        pin.length > idx
                          ? "bg-primary border-primary scale-110 shadow-sm shadow-primary"
                          : "border-border bg-muted/50"
                      }`}
                    />
                  ))}
                </div>
              </div>

              {/* Numpad */}
              <div className="grid grid-cols-3 gap-2 pt-1 max-w-[260px] mx-auto">
                {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((num) => (
                  <button
                    key={num}
                    type="button"
                    disabled={loading}
                    onClick={() => handlePinDigit(num)}
                    className="num size-16 rounded-xl border border-border bg-card/60 text-lg font-bold hover:bg-primary/10 hover:border-primary/40 active:scale-95 transition-all"
                  >
                    {num}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={handlePinClear}
                  className="size-16 rounded-xl border border-border text-xs font-semibold text-muted-foreground hover:bg-muted active:scale-95 transition-all"
                >
                  Clear
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => handlePinDigit("0")}
                  className="num size-16 rounded-xl border border-border bg-card/60 text-lg font-bold hover:bg-primary/10 hover:border-primary/40 active:scale-95 transition-all"
                >
                  0
                </button>
                <button
                  type="button"
                  onClick={handlePinBackspace}
                  className="size-16 rounded-xl border border-border text-base text-muted-foreground hover:bg-muted active:scale-95 transition-all"
                >
                  ⌫
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleCredentialsSubmit} className="space-y-3.5">
              <Field label="Email / Mobile">
                <Input
                  type="email"
                  required
                  autoFocus
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="admin@mobilestore.in"
                />
              </Field>

              <Field label="Password">
                <Input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                />
              </Field>

              <Button type="submit" size="lg" className="w-full font-bold mt-2" disabled={loading}>
                {loading ? "Signing In..." : "Sign In to ERP"}
              </Button>
            </form>
          )}


            </>
          )}
        </Card>

      </div>
    </div>
  );
}
