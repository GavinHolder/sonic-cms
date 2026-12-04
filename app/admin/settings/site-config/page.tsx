"use client";

import { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import AdminLayout from "@/components/admin/AdminLayout";
import { useToast } from "@/components/admin/ToastProvider";
import MediaPickerModal from "@/components/admin/MediaPickerModal";
import { fetchWithRefresh } from "@/lib/fetch-with-refresh";

interface SiteConfig {
  companyName: string;
  tagline: string;
  logoUrl: string;
  faviconUrl: string;
  phone: string;
  email: string;
  address: string;
  city: string;
  postalCode: string;
  country: string;
  facebook: string;
  instagram: string;
  twitter: string;
  linkedin: string;
  youtube: string;
  tiktok: string;
  navbarStyle: string;
  hideOverHero: boolean;
  heroFullNavbar: boolean;
  defaultTheme: string;
  copyrightText: string;
  showRegulatory: boolean;
  homePage: string;
}

interface PageOption {
  slug: string;
  title: string;
  type: string;
}

const DEFAULTS: SiteConfig = {
  companyName: "", tagline: "", logoUrl: "", faviconUrl: "",
  phone: "", email: "", address: "", city: "", postalCode: "", country: "",
  facebook: "", instagram: "", twitter: "", linkedin: "", youtube: "", tiktok: "",
  navbarStyle: "standard",
  hideOverHero: false,
  heroFullNavbar: false,
  defaultTheme: "light",
  copyrightText: "", showRegulatory: false,
  homePage: "",
};

export default function SiteConfigPage() {
  return (
    <AdminLayout title="Site Configuration" subtitle="Company details auto-populate the Navbar and Footer">
      <SiteConfigForm />
    </AdminLayout>
  );
}

function SiteConfigForm() {
  const router = useRouter();
  const toast = useToast();
  const [config, setConfig] = useState<SiteConfig>(DEFAULTS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [uploadingFavicon, setUploadingFavicon] = useState(false);
  const [mediaPicker, setMediaPicker] = useState<"logoUrl" | "faviconUrl" | null>(null);
  const [pages, setPages] = useState<PageOption[]>([]);
  const logoRef = useRef<HTMLInputElement>(null);
  const faviconRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    async function load() {
      const [meRes, cfgRes, pagesRes] = await Promise.all([
        fetch("/api/auth/me"),
        fetch("/api/site-config"),
        fetch("/api/pages?limit=200"),
      ]);
      if (!meRes.ok) { router.replace("/admin/login"); return; }
      if (cfgRes.ok) {
        const { data } = await cfgRes.json();
        setConfig({ ...DEFAULTS, ...data, homePage: data.homePage ?? "" });
      }
      if (pagesRes.ok) {
        const { data } = await pagesRes.json();
        const opts: PageOption[] = (Array.isArray(data) ? data : data?.pages ?? [])
          .filter((p: PageOption) => p.slug && p.slug !== "/")
          .map((p: PageOption) => ({ slug: p.slug, title: p.title, type: p.type }));
        setPages(opts);
      }
      setLoading(false);
    }
    load();
  }, [router]);

  function set(field: keyof SiteConfig, value: string | boolean) {
    setConfig((prev) => ({ ...prev, [field]: value }));
  }

  async function uploadImage(file: File, field: "logoUrl" | "faviconUrl") {
    const setter = field === "logoUrl" ? setUploadingLogo : setUploadingFavicon;
    setter(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/media/upload-simple", { method: "POST", body: fd });
      if (!res.ok) {
        // Show the server's reason when it gives one (e.g. unsupported file content).
        const body: { error?: unknown } | null = await res.json().catch(() => null);
        throw new Error(typeof body?.error === "string" ? body.error : "");
      }
      const { url } = await res.json();
      set(field, url);
      toast.success("Image uploaded");
    } catch (err) {
      const reason = err instanceof Error ? err.message : "";
      toast.error(reason ? `Upload failed: ${reason}` : "Upload failed");
    } finally {
      setter(false);
    }
  }

  async function save() {
    setSaving(true);
    try {
      const res = await fetchWithRefresh("/api/site-config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(config),
      });
      if (!res.ok) throw new Error();
      toast.success("Site configuration saved");
    } catch {
      toast.error("Failed to save");
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="text-center py-5">
        <div className="spinner-border spinner-border-sm text-primary" role="status" />
        <div className="text-muted mt-2 small">Loading…</div>
      </div>
    );
  }

  return (
    <div className="d-flex flex-column gap-4" style={{ maxWidth: 760 }}>

      {/* Company */}
      <div className="card shadow-sm">
        <div className="card-header py-2 px-3 fw-semibold" style={{ fontSize: "0.875rem" }}>
          <i className="bi bi-building me-2 text-primary" />Company
        </div>
        <div className="card-body p-3">
          <div className="row g-3">
            <div className="col-12 col-md-6">
              <label className="form-label small fw-semibold mb-1">Company Name</label>
              <input className="form-control form-control-sm" value={config.companyName}
                onChange={(e) => set("companyName", e.target.value)} placeholder="Acme Corp" />
            </div>
            <div className="col-12 col-md-6">
              <label className="form-label small fw-semibold mb-1">Tagline</label>
              <input className="form-control form-control-sm" value={config.tagline}
                onChange={(e) => set("tagline", e.target.value)} placeholder="Short description or slogan" />
            </div>
          </div>
        </div>
      </div>

      {/* Branding */}
      <div className="card shadow-sm">
        <div className="card-header py-2 px-3 fw-semibold" style={{ fontSize: "0.875rem" }}>
          <i className="bi bi-image me-2 text-primary" />Branding
        </div>
        <div className="card-body p-3">
          <div className="row g-4">

            {/* Logo */}
            <div className="col-12 col-md-6">
              <label className="form-label small fw-semibold mb-1">Logo</label>
              <div className="d-flex align-items-center gap-2 mb-2">
                {config.logoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={config.logoUrl} alt="Logo" style={{ height: 48, maxWidth: 160, objectFit: "contain", borderRadius: 4, background: "#f8f9fa", padding: "4px 8px", border: "1px solid #dee2e6" }} />
                ) : (
                  <div className="text-muted small d-flex align-items-center justify-content-center"
                    style={{ height: 48, width: 120, border: "1px dashed #dee2e6", borderRadius: 4, fontSize: "0.75rem" }}>
                    No logo
                  </div>
                )}
                <div className="d-flex flex-column gap-1">
                  <button className="btn btn-sm btn-outline-primary" style={{ fontSize: "0.75rem" }}
                    onClick={() => logoRef.current?.click()} disabled={uploadingLogo}>
                    {uploadingLogo ? <span className="spinner-border spinner-border-sm" /> : <><i className="bi bi-upload me-1" />Upload</>}
                  </button>
                  <button className="btn btn-sm btn-outline-secondary" style={{ fontSize: "0.75rem" }}
                    onClick={() => setMediaPicker("logoUrl")}>
                    <i className="bi bi-images me-1" />Browse
                  </button>
                  {config.logoUrl && (
                    <button className="btn btn-sm btn-outline-danger" style={{ fontSize: "0.75rem" }} onClick={() => set("logoUrl", "")}>
                      Remove
                    </button>
                  )}
                </div>
              </div>
              <input ref={logoRef} type="file" accept="image/*" className="d-none"
                onChange={(e) => { if (e.target.files?.[0]) uploadImage(e.target.files[0], "logoUrl"); e.target.value = ""; }} />
              <input className="form-control form-control-sm" value={config.logoUrl}
                onChange={(e) => set("logoUrl", e.target.value)} placeholder="Or paste URL…" />
            </div>

            {/* Favicon */}
            <div className="col-12 col-md-6">
              <label className="form-label small fw-semibold mb-1">Favicon</label>
              <div className="d-flex align-items-center gap-2 mb-2">
                {config.faviconUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={config.faviconUrl} alt="Favicon" style={{ height: 32, width: 32, objectFit: "contain", borderRadius: 4, background: "#f8f9fa", padding: 4, border: "1px solid #dee2e6" }} />
                ) : (
                  <div className="text-muted small d-flex align-items-center justify-content-center"
                    style={{ height: 32, width: 32, border: "1px dashed #dee2e6", borderRadius: 4 }}>
                    <i className="bi bi-image" style={{ fontSize: "0.75rem" }} />
                  </div>
                )}
                <div className="d-flex flex-column gap-1">
                  <button className="btn btn-sm btn-outline-primary" style={{ fontSize: "0.75rem" }}
                    onClick={() => faviconRef.current?.click()} disabled={uploadingFavicon}>
                    {uploadingFavicon ? <span className="spinner-border spinner-border-sm" /> : <><i className="bi bi-upload me-1" />Upload</>}
                  </button>
                  <button className="btn btn-sm btn-outline-secondary" style={{ fontSize: "0.75rem" }}
                    onClick={() => setMediaPicker("faviconUrl")}>
                    <i className="bi bi-images me-1" />Browse
                  </button>
                  {config.faviconUrl && (
                    <button className="btn btn-sm btn-outline-danger" style={{ fontSize: "0.75rem" }} onClick={() => set("faviconUrl", "")}>
                      Remove
                    </button>
                  )}
                </div>
              </div>
              <input ref={faviconRef} type="file" accept="image/*,.ico" className="d-none"
                onChange={(e) => { if (e.target.files?.[0]) uploadImage(e.target.files[0], "faviconUrl"); e.target.value = ""; }} />
              <input className="form-control form-control-sm" value={config.faviconUrl}
                onChange={(e) => set("faviconUrl", e.target.value)} placeholder="Or paste URL…" />
              <div className="text-muted mt-1" style={{ fontSize: "0.7rem" }}>Recommended: 32×32 or 64×64 PNG/ICO</div>
            </div>

          </div>
        </div>
      </div>

      {/* Contact */}
      <div className="card shadow-sm">
        <div className="card-header py-2 px-3 fw-semibold" style={{ fontSize: "0.875rem" }}>
          <i className="bi bi-telephone me-2 text-primary" />Contact Details
        </div>
        <div className="card-body p-3">
          <div className="row g-3">
            <div className="col-12 col-md-6">
              <label className="form-label small fw-semibold mb-1">Phone</label>
              <input className="form-control form-control-sm" value={config.phone}
                onChange={(e) => set("phone", e.target.value)} placeholder="+27 00 000 0000" />
            </div>
            <div className="col-12 col-md-6">
              <label className="form-label small fw-semibold mb-1">Email</label>
              <input className="form-control form-control-sm" type="email" value={config.email}
                onChange={(e) => set("email", e.target.value)} placeholder="info@yourcompany.co.za" />
            </div>
            <div className="col-12">
              <label className="form-label small fw-semibold mb-1">Street Address</label>
              <input className="form-control form-control-sm" value={config.address}
                onChange={(e) => set("address", e.target.value)} placeholder="123 Main Road" />
            </div>
            <div className="col-12 col-md-5">
              <label className="form-label small fw-semibold mb-1">City</label>
              <input className="form-control form-control-sm" value={config.city}
                onChange={(e) => set("city", e.target.value)} placeholder="Johannesburg" />
            </div>
            <div className="col-6 col-md-3">
              <label className="form-label small fw-semibold mb-1">Postal Code</label>
              <input className="form-control form-control-sm" value={config.postalCode}
                onChange={(e) => set("postalCode", e.target.value)} placeholder="2000" />
            </div>
            <div className="col-6 col-md-4">
              <label className="form-label small fw-semibold mb-1">Country</label>
              <input className="form-control form-control-sm" value={config.country}
                onChange={(e) => set("country", e.target.value)} placeholder="South Africa" />
            </div>
          </div>
        </div>
      </div>

      {/* Social Links */}
      <div className="card shadow-sm">
        <div className="card-header py-2 px-3 fw-semibold" style={{ fontSize: "0.875rem" }}>
          <i className="bi bi-share me-2 text-primary" />Social Links
        </div>
        <div className="card-body p-3">
          <div className="row g-3">
            {([
              ["facebook", "bi-facebook", "Facebook"],
              ["instagram", "bi-instagram", "Instagram"],
              ["tiktok", "bi-tiktok", "TikTok"],
              ["twitter", "bi-twitter-x", "Twitter / X"],
              ["linkedin", "bi-linkedin", "LinkedIn"],
              ["youtube", "bi-youtube", "YouTube"],
            ] as const).map(([field, icon, label]) => (
              <div key={field} className="col-12 col-md-6">
                <label className="form-label small fw-semibold mb-1">
                  <i className={`bi ${icon} me-1`} />{label}
                </label>
                <input className="form-control form-control-sm" value={config[field as keyof SiteConfig] as string}
                  onChange={(e) => set(field as keyof SiteConfig, e.target.value)} placeholder="https://…" />
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Navbar Style */}
      <div className="card shadow-sm">
        <div className="card-header py-2 px-3 fw-semibold" style={{ fontSize: "0.875rem" }}>
          <i className="bi bi-layout-navbar me-2 text-primary" />Navbar Style
        </div>
        <div className="card-body p-3">
          <div className="row g-3">
            <div className="col-12">
              <div className="d-flex gap-3">
                {[
                  { value: "standard", label: "Standard", desc: "Logo · Links · CTA button", icon: "bi-layout-navbar" },
                  { value: "tall", label: "Tall + Contact", desc: "Logo · Links · Phone + social icons", icon: "bi-telephone-fill" },
                ].map((opt) => (
                  <label key={opt.value}
                    className="d-flex align-items-start gap-2 p-3 rounded border cursor-pointer"
                    style={{
                      flex: 1, cursor: "pointer",
                      borderColor: config.navbarStyle === opt.value ? "#0d6efd" : "#dee2e6",
                      background: config.navbarStyle === opt.value ? "#eff6ff" : "#fff",
                      transition: "all 150ms",
                    }}
                  >
                    <input type="radio" name="navbarStyle" value={opt.value}
                      checked={config.navbarStyle === opt.value}
                      onChange={() => set("navbarStyle", opt.value)}
                      className="mt-1 flex-shrink-0" />
                    <div>
                      <div className="fw-semibold small"><i className={`bi ${opt.icon} me-1`} />{opt.label}</div>
                      <div className="text-muted" style={{ fontSize: "0.75rem" }}>{opt.desc}</div>
                    </div>
                  </label>
                ))}
              </div>
              {config.navbarStyle === "tall" && !config.phone && (
                <div className="alert alert-warning mt-2 py-2 px-3 mb-0" style={{ fontSize: "0.8rem" }}>
                  <i className="bi bi-exclamation-triangle me-1" />
                  Add a phone number in Contact Details above — it will appear in the tall navbar.
                </div>
              )}

              <div className="form-check form-switch mt-3">
                <input className="form-check-input" type="checkbox" id="hideOverHero"
                  checked={config.hideOverHero}
                  onChange={() => { set("hideOverHero", !config.hideOverHero); set("heroFullNavbar", false); }} />
                <label className="form-check-label small" htmlFor="hideOverHero">
                  <span className="fw-semibold">Hide navbar over hero</span>
                  <span className="text-muted d-block" style={{ fontSize: "0.75rem" }}>
                    Hide the navbar while the hero is on screen; reveal it (fade in) once the visitor scrolls down. Off = navbar always shown (transparent over hero).
                  </span>
                </label>
              </div>

              {/* Mutually exclusive with "Hide navbar over hero" above — both fight over
                  what the navbar looks like before any scrolling has happened, so turning
                  one on always turns the other off (see the onChange handlers). */}
              <div className="form-check form-switch mt-2">
                <input className="form-check-input" type="checkbox" id="heroFullNavbar"
                  checked={config.heroFullNavbar}
                  onChange={() => { set("heroFullNavbar", !config.heroFullNavbar); set("hideOverHero", false); }} />
                <label className="form-check-label small" htmlFor="heroFullNavbar">
                  <span className="fw-semibold">Full navbar over hero</span>
                  <span className="text-muted d-block" style={{ fontSize: "0.75rem" }}>
                    Show the complete navbar (all links, CTA button, solid background) immediately at the top of the hero, instead of the minimal transparent version — the hero content is pushed down to clear it, exactly like every other section already does.
                  </span>
                </label>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Default Theme */}
      <div className="card shadow-sm">
        <div className="card-header py-2 px-3 fw-semibold" style={{ fontSize: "0.875rem" }}>
          <i className="bi bi-circle-half me-2 text-primary" />Default Theme
        </div>
        <div className="card-body p-3">
          <div className="d-flex gap-3">
            {[
              { value: "light", label: "Light", desc: "Light backgrounds by default", icon: "bi-sun" },
              { value: "dark", label: "Dark", desc: "Dark backgrounds by default", icon: "bi-moon-stars" },
            ].map((opt) => (
              <label key={opt.value}
                className="d-flex align-items-start gap-2 p-3 rounded border"
                style={{
                  flex: 1, cursor: "pointer",
                  borderColor: config.defaultTheme === opt.value ? "#0d6efd" : "#dee2e6",
                  background: config.defaultTheme === opt.value ? "#eff6ff" : "#fff",
                  transition: "all 150ms",
                }}
              >
                <input type="radio" name="defaultTheme" value={opt.value}
                  checked={config.defaultTheme === opt.value}
                  onChange={() => set("defaultTheme", opt.value)}
                  className="mt-1 flex-shrink-0" />
                <div>
                  <div className="fw-semibold small"><i className={`bi ${opt.icon} me-1`} />{opt.label}</div>
                  <div className="text-muted" style={{ fontSize: "0.75rem" }}>{opt.desc}</div>
                </div>
              </label>
            ))}
          </div>
          <div className="text-muted mt-2" style={{ fontSize: "0.72rem" }}>
            The theme a first-time visitor sees before they toggle. Theme-aware sections and Volt cards adapt to this.
          </div>
        </div>
      </div>

      {/* Footer */}
      <div className="card shadow-sm">
        <div className="card-header py-2 px-3 fw-semibold" style={{ fontSize: "0.875rem" }}>
          <i className="bi bi-layout-text-window-reverse me-2 text-primary" />Footer Options
        </div>
        <div className="card-body p-3">
          <div className="row g-3">
            <div className="col-12">
              <label className="form-label small fw-semibold mb-1">Copyright Text</label>
              <input className="form-control form-control-sm" value={config.copyrightText}
                onChange={(e) => set("copyrightText", e.target.value)}
                placeholder={`© ${new Date().getFullYear()} Your Company. All rights reserved.`} />
              <div className="text-muted mt-1" style={{ fontSize: "0.7rem" }}>Leave blank to auto-generate from company name + year.</div>
            </div>
            <div className="col-12">
              <div className="form-check">
                <input className="form-check-input" type="checkbox" id="showRegulatory"
                  checked={config.showRegulatory} onChange={(e) => set("showRegulatory", e.target.checked)} />
                <label className="form-check-label small" htmlFor="showRegulatory">
                  Show Regulatory / Compliance badge in footer
                </label>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Homepage Entry Point */}
      <div className="card shadow-sm border-primary">
        <div className="card-header py-2 px-3 fw-semibold" style={{ fontSize: "0.875rem", background: "#eff6ff" }}>
          <i className="bi bi-house-door me-2 text-primary" />Homepage Entry Point
        </div>
        <div className="card-body p-3">
          <label className="form-label small fw-semibold mb-1">Which page loads at <code>/</code> (your website root)?</label>
          <select
            className="form-select form-select-sm"
            value={config.homePage}
            onChange={(e) => set("homePage", e.target.value)}
          >
            <option value="">— Default: Landing page with sections —</option>
            {pages.map((p) => (
              <option key={p.slug} value={p.slug}>
                {p.title} ({p.type}) — /{p.slug}
              </option>
            ))}
          </select>
          <div className="text-muted mt-2" style={{ fontSize: "0.75rem" }}>
            <i className="bi bi-info-circle me-1" />
            When set, visitors going to <code>/</code> are served this page — the URL stays <code>/</code>, nothing is exposed.
            Leave blank to use the default section-based landing page.
          </div>
        </div>
      </div>

      {/* Save */}
      <div className="d-flex justify-content-end">
        <button className="btn btn-primary px-4" onClick={save} disabled={saving}>
          {saving ? <><span className="spinner-border spinner-border-sm me-2" />Saving…</> : <><i className="bi bi-check2 me-2" />Save Configuration</>}
        </button>
      </div>

      <MediaPickerModal
        isOpen={mediaPicker !== null}
        onClose={() => setMediaPicker(null)}
        onSelect={(url) => { if (mediaPicker) set(mediaPicker, url); }}
        filterType="image"
      />

    </div>
  );
}
