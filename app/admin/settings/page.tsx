"use client";

import { useState, useEffect } from "react";
import AdminLayout from "@/components/admin/AdminLayout";
import { useConfirm, useAlert } from "@/components/admin/ConfirmProvider";
import UpdateModal from "@/components/admin/UpdateModal";
import { useHelpText } from "@/hooks/useHelpText";
import MediaPickerModal from "@/components/admin/MediaPickerModal";
import MediaUploadModal from "@/components/admin/MediaUploadModal";
import {
  getCMSSettings,
  saveCMSSettings,
  resetCMSSettings,
  restoreAllBanners,
  type CMSSettings,
} from "@/lib/cms-settings";
import BrandTokenEditor from "@/components/admin/BrandTokenEditor";
import BackupRestore from "@/components/admin/BackupRestore";
import EmailAppearanceSettings, { DEFAULT_EMAIL_COLORS } from "@/components/admin/EmailAppearanceSettings";
import GoogleSettingsTab from "@/components/admin/GoogleSettingsTab";

type SettingsCategory =
  | "cms-updates"
  | "site"
  | "brand"
  | "ui"
  | "editor"
  | "preview"
  | "scroll"
  | "data"
  | "about"
  | "email"
  | "features"
  | "google";

const BASE_CATEGORIES: Array<{
  id: SettingsCategory;
  label: string;
  icon: string;
}> = [
  { id: "site", label: "Site", icon: "bi-globe2" },
  { id: "brand", label: "Brand", icon: "bi-brush" },
  { id: "ui", label: "UI Preferences", icon: "bi-palette" },
  { id: "editor", label: "Editor", icon: "bi-pencil-square" },
  { id: "preview", label: "Preview", icon: "bi-eye" },
  { id: "scroll", label: "Scroll Behavior", icon: "bi-arrows-vertical" },
  { id: "data", label: "Backup & Restore", icon: "bi-archive" },
  { id: "email", label: "Email & SMTP", icon: "bi-envelope-at" },
  { id: "google" as SettingsCategory, label: "Google Integration", icon: "bi-google" },
  { id: "about", label: "About", icon: "bi-info-circle" },
];

/** Inline helper text — only renders when showHelpTips is enabled */
function HelpTip({ children }: { children: React.ReactNode }) {
  return <div className="form-text mt-1">{children}</div>;
}

function AboutSection() {
  const [version, setVersion] = useState<string>("…");
  const [releaseDate, setReleaseDate] = useState<string>("");
  useEffect(() => {
    fetch("/cms-version.json")
      .then(r => r.json())
      .then((d: { version?: string; date?: string }) => {
        if (d.version) setVersion(d.version);
        if (d.date) setReleaseDate(d.date);
      })
      .catch(() => {});
  }, []);

  return (
    <div>
      <h5 className="fw-semibold mb-4">
        <i className="bi bi-info-circle me-2 text-secondary"></i>
        About
      </h5>

      {/* Product card */}
      <div className="card shadow-sm mb-3">
        <div className="card-body">
          <div className="d-flex align-items-center gap-3">
            <div
              className="d-flex align-items-center justify-content-center rounded-circle bg-primary flex-shrink-0"
              style={{ width: "48px", height: "48px" }}
            >
              <i className="bi bi-speedometer2 text-white fs-5"></i>
            </div>
            <div>
              <h6 className="mb-1 fw-bold">BLANK CMS</h6>
              <p className="mb-0 small text-muted">
                Version {version}{releaseDate ? ` · Released ${releaseDate}` : ""} · Content Management System
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Developer contact card */}
      <div className="card shadow-sm">
        <div className="card-header bg-transparent fw-semibold small">Developer</div>
        <div className="card-body py-3">
          <div className="d-flex align-items-center gap-3">
            <div
              className="d-flex align-items-center justify-content-center rounded-circle bg-secondary bg-opacity-10 flex-shrink-0"
              style={{ width: "48px", height: "48px" }}
            >
              <i className="bi bi-person-circle text-secondary fs-4"></i>
            </div>
            <div>
              <div className="fw-semibold">Gavin</div>
              <a href="mailto:mangleholder@gmail.com" className="small text-muted text-decoration-none">
                mangleholder@gmail.com
              </a>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function SettingsPage() {
  const { showHelp } = useHelpText();
  const confirm = useConfirm();
  const showAlert = useAlert();
  const [settings, setSettings] = useState<CMSSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [activeCategory, setActiveCategoryState] = useState<SettingsCategory>(() => {
    if (typeof window !== "undefined") {
      const hash = window.location.hash.replace("#", "");
      const valid = ["site", "brand", "ui", "editor", "preview", "scroll", "data", "email", "about", "cms-updates", "features", "google"];
      if (valid.includes(hash)) return hash as SettingsCategory;
    }
    return "site";
  });
  const setActiveCategory = (cat: SettingsCategory) => {
    setActiveCategoryState(cat);
    window.location.hash = cat;
  };
  const [userRole, setUserRole] = useState<string | null>(null);
  const [userRoleLoaded, setUserRoleLoaded] = useState(false);

  // Email settings state (stored in DB via /api/settings/email)
  const [emailSettings, setEmailSettings] = useState({
    smtp_host: "",
    smtp_port: "587",
    smtp_user: "",
    smtp_pass: "",
    smtp_from: "",
    smtp_secure: "false",
    admin_email: "",
    seo_alert_email: "",
    forms_require_email_code: "false",
  });
  const [emailSaving, setEmailSaving] = useState(false);
  const [emailSuccess, setEmailSuccess] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [emailTesting, setEmailTesting] = useState(false);
  const [emailAppearance, setEmailAppearance] = useState({
    subjectPrefix: 'New enquiry —',
    headerTagline: 'You have a new website enquiry',
    footerText: 'Reply directly to this email to respond to the enquirer.',
    showLogo: true,
    showCompanyName: true,
    ...DEFAULT_EMAIL_COLORS,
  })
  const [showEmailPreview, setShowEmailPreview] = useState(false)
  const [previewHtml, setPreviewHtml] = useState('')
  const [previewLoading, setPreviewLoading] = useState(false)

  // Maintenance mode
  const [maintenanceEnabled, setMaintenanceEnabled] = useState(false);
  const [maintenanceTemplate, setMaintenanceTemplate] = useState<"plain" | "construction" | "custom" | "page">("plain");
  const [maintenancePageSlug, setMaintenancePageSlug] = useState("");
  const [standalonePages, setStandalonePages] = useState<{ slug: string; title: string }[]>([]);
  const [maintenanceCustomImage, setMaintenanceCustomImage] = useState("");
  const [maintenancePrimary, setMaintenancePrimary] = useState("#78BE20");
  const [maintenanceDark, setMaintenanceDark] = useState("#53565A");
  const [maintenanceLight, setMaintenanceLight] = useState("#BBBCBC");
  const [maintenanceScheme, setMaintenanceScheme] = useState<"light" | "dark">("light");
  const [maintenanceLoading, setMaintenanceLoading] = useState(true);
  const [maintenanceSaving, setMaintenanceSaving] = useState(false);
  const [maintenanceMsg, setMaintenanceMsg] = useState<string | null>(null);

  // CMS Update modal
  const [showUpdateModal, setShowUpdateModal] = useState(false);
  const [showMediaPicker, setShowMediaPicker] = useState<string | null>(null);
  const [showMediaUpload, setShowMediaUpload] = useState<string | null>(null);
  const [updateModalInfo, setUpdateModalInfo] = useState<Parameters<typeof UpdateModal>[0]["info"]>(null);

  // CMS Update config (GitHub settings)
  const [ghConfig, setGhConfig] = useState({
    githubPatSet: false,
    githubPatHint: "",
    githubRepoOwner: "",
    githubRepoName: "",
    githubWorkflowId: "deploy.yml",
    upstreamVersionUrl: "",
    updateChannel: "latest",
  });
  const [ghPat, setGhPat] = useState(""); // only set when user is changing it
  const [ghSaving, setGhSaving] = useState(false);
  const [ghMsg, setGhMsg] = useState<string | null>(null);
  const [ghError, setGhError] = useState<string | null>(null);
  const [showPat, setShowPat] = useState(false);
  const [ghVerifying, setGhVerifying] = useState(false);
  const [ghVerifyResults, setGhVerifyResults] = useState<{
    pat: { ok: boolean; detail: string };
    repo: { ok: boolean; detail: string };
    workflow: { ok: boolean; detail: string };
    upstream: { ok: boolean; detail: string };
  } | null>(null);

  useEffect(() => {
    fetch("/api/admin/updates/config")
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d) setGhConfig(d); })
      .catch(() => {});
  }, []);

  async function handleVerifyGhConfig() {
    setGhVerifying(true);
    setGhVerifyResults(null);
    try {
      const body: Record<string, string> = {
        githubRepoOwner: ghConfig.githubRepoOwner,
        githubRepoName: ghConfig.githubRepoName,
        githubWorkflowId: ghConfig.githubWorkflowId,
        upstreamVersionUrl: ghConfig.upstreamVersionUrl,
        updateChannel: ghConfig.updateChannel,
      };
      if (ghPat) body.githubPat = ghPat;
      const res = await fetch("/api/admin/updates/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (data.results) setGhVerifyResults(data.results);
      else setGhError(data.error ?? "Verification failed");
    } catch {
      setGhError("Network error during verification");
    } finally {
      setGhVerifying(false);
    }
  }

  async function handleSaveGhConfig() {
    setGhSaving(true); setGhMsg(null); setGhError(null);
    try {
      const body: Record<string, string> = {
        githubRepoOwner: ghConfig.githubRepoOwner,
        githubRepoName: ghConfig.githubRepoName,
        githubWorkflowId: ghConfig.githubWorkflowId,
        upstreamVersionUrl: ghConfig.upstreamVersionUrl,
        updateChannel: ghConfig.updateChannel,
      };
      if (ghPat) body.githubPat = ghPat;
      const res = await fetch("/api/admin/updates/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to save");
      setGhConfig(data);
      setGhPat("");
      setShowPat(false);
      setGhMsg("GitHub config saved.");
    } catch (err) {
      setGhError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setGhSaving(false);
    }
  }

  useEffect(() => {
    setSettings(getCMSSettings());
  }, []);

  useEffect(() => {
    fetch("/api/admin/maintenance")
      .then((r) => r.json())
      .then((d) => {
        setMaintenanceEnabled(Boolean(d.enabled));
        if (d.template)     setMaintenanceTemplate(d.template);
        if (d.customImage)  setMaintenanceCustomImage(d.customImage);
        if (d.primaryColor) setMaintenancePrimary(d.primaryColor);
        if (d.darkColor)    setMaintenanceDark(d.darkColor);
        if (d.lightColor)   setMaintenanceLight(d.lightColor);
        if (d.colorScheme)  setMaintenanceScheme(d.colorScheme);
        if (d.pageSlug)     setMaintenancePageSlug(d.pageSlug);
      })
      .catch(() => {})
      .finally(() => setMaintenanceLoading(false));
    // Load standalone pages for the "Standalone Page" maintenance template picker
    fetch("/api/pages?type=standalone")
      .then((r) => r.json())
      .then((d) => {
        const pages = (d?.data?.pages ?? []).map((p: { slug: string; title: string }) => ({ slug: p.slug, title: p.title }));
        setStandalonePages(pages);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    fetch("/api/auth/me")
      .then((r) => r.json())
      .then((d) => {
        if (d.success && d.data?.user?.role) {
          setUserRole(d.data.user.role);
        }
      })
      .catch(() => {})
      .finally(() => setUserRoleLoaded(true));
  }, []);

  useEffect(() => {
    fetch('/api/settings/email')
      .then((r) => r.json())
      .then((data) => {
        if (data.settings) {
          setEmailSettings((prev) => ({ ...prev, ...data.settings }))
        }
        if (data.emailAppearance) {
          setEmailAppearance((prev) => ({ ...prev, ...data.emailAppearance }))
        }
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (successMessage) {
      const timer = setTimeout(() => setSuccessMessage(null), 3000);
      return () => clearTimeout(timer);
    }
  }, [successMessage]);

  useEffect(() => {
    if (emailSuccess) {
      const t = setTimeout(() => setEmailSuccess(null), 3000);
      return () => clearTimeout(t);
    }
  }, [emailSuccess]);

  const handleSave = async () => {
    if (!settings) return;
    setSaving(true);
    try {
      saveCMSSettings(settings);
      setSuccessMessage("Settings saved successfully!");
    } catch (error) {
      console.error("Error saving settings:", error);
      await showAlert("Failed to save settings. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const handleToggleMaintenance = async (enabled: boolean) => {
    setMaintenanceSaving(true);
    setMaintenanceMsg(null);
    try {
      const res = await fetch("/api/admin/maintenance", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      if (!res.ok) throw new Error("Failed");
      setMaintenanceEnabled(enabled);
      setMaintenanceMsg(enabled ? "Maintenance mode enabled." : "Maintenance mode disabled.");
      setTimeout(() => setMaintenanceMsg(null), 3000);
    } catch {
      setMaintenanceMsg("Failed to update maintenance mode.");
    } finally {
      setMaintenanceSaving(false);
    }
  };

  const handleSaveMaintenanceTemplate = async (
    template: "plain" | "construction" | "custom" | "page",
    opts?: { customImage?: string; primaryColor?: string; darkColor?: string; lightColor?: string; colorScheme?: string; pageSlug?: string },
  ) => {
    setMaintenanceSaving(true);
    setMaintenanceMsg(null);
    try {
      const res = await fetch("/api/admin/maintenance", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          template,
          colorScheme:  opts?.colorScheme  ?? maintenanceScheme,
          customImage:  opts?.customImage  ?? maintenanceCustomImage,
          primaryColor: opts?.primaryColor ?? maintenancePrimary,
          darkColor:    opts?.darkColor    ?? maintenanceDark,
          lightColor:   opts?.lightColor   ?? maintenanceLight,
          pageSlug:     opts?.pageSlug     ?? maintenancePageSlug,
        }),
      });
      if (!res.ok) throw new Error("Failed");
      setMaintenanceTemplate(template);
      if (opts?.pageSlug !== undefined) setMaintenancePageSlug(opts.pageSlug);
      if (opts?.colorScheme  !== undefined) setMaintenanceScheme(opts.colorScheme as "light" | "dark");
      if (opts?.customImage  !== undefined) setMaintenanceCustomImage(opts.customImage);
      if (opts?.primaryColor !== undefined) setMaintenancePrimary(opts.primaryColor);
      if (opts?.darkColor    !== undefined) setMaintenanceDark(opts.darkColor);
      if (opts?.lightColor   !== undefined) setMaintenanceLight(opts.lightColor);
      setMaintenanceMsg("Settings saved.");
      setTimeout(() => setMaintenanceMsg(null), 3000);
    } catch {
      setMaintenanceMsg("Failed to save.");
    } finally {
      setMaintenanceSaving(false);
    }
  };

  const handlePreviewMaintenance = () => {
    const p = new URLSearchParams({
      template: maintenanceTemplate,
      scheme:   maintenanceScheme,
      primary:  maintenancePrimary,
      dark:     maintenanceDark,
      light:    maintenanceLight,
    });
    if (maintenanceCustomImage) p.set("customImage", maintenanceCustomImage);
    window.open(`/maintenance-preview?${p.toString()}`, "_blank");
  };

  const handleReset = async () => {
    if (await confirm("Are you sure you want to reset all settings to default?")) {
      const defaultSettings = resetCMSSettings();
      setSettings(defaultSettings);
      setSuccessMessage("Settings reset to default!");
    }
  };

  const handleRestoreBanners = () => {
    restoreAllBanners();
    setSettings((prev) => (prev ? { ...prev, dismissedBanners: [] } : prev));
    setSuccessMessage("All info banners restored!");
  };

  /** Save email/SMTP settings to the backend via POST /api/settings/email */
  const handleSaveEmail = async () => {
    setEmailSaving(true);
    setEmailError(null);
    try {
      const res = await fetch("/api/settings/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...emailSettings, emailAppearance }),
      });
      if (res.status === 403) {
        const data = await res.json().catch(() => null);
        setEmailError(data?.error?.message || "Only a Super Admin can change email settings.");
        return;
      }
      if (!res.ok) throw new Error("Failed to save");
      setEmailSuccess("Email settings saved!");
    } catch {
      setEmailError("Failed to save email settings. Please try again.");
    } finally {
      setEmailSaving(false);
    }
  };

  /** Test SMTP connection using the current form values — no save required first */
  const handleTestEmail = async () => {
    if (!emailSettings.smtp_host || !emailSettings.smtp_user) {
      setEmailError("Enter SMTP host and username before testing.");
      return;
    }
    if (!emailSettings.admin_email) {
      setEmailError("Enter an admin notification email to receive the test.");
      return;
    }
    setEmailTesting(true);
    setEmailError(null);
    try {
      const res = await fetch("/api/settings/email/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(emailSettings),
      });
      const data = await res.json();
      if (!res.ok) throw new Error((typeof data.error === "string" ? data.error : data.error?.message) || "Test failed");
      setEmailSuccess(`Test email sent to ${emailSettings.admin_email}! Check your inbox.`);
    } catch (err: unknown) {
      setEmailError(err instanceof Error ? err.message : "Test failed");
    } finally {
      setEmailTesting(false);
    }
  };

  const handlePreviewEmail = async () => {
    setPreviewLoading(true)
    try {
      const res = await fetch('/api/settings/email/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(emailAppearance),
      })
      const data = await res.json()
      setPreviewHtml(data.html)
      setShowEmailPreview(true)
    } catch {
      // Silently ignore preview failure
    } finally {
      setPreviewLoading(false)
    }
  }

  if (!settings || !userRoleLoaded) {
    return (
      <AdminLayout title="Settings" subtitle="Loading...">
        <div className="d-flex justify-content-center py-5">
          <div className="spinner-border text-primary" role="status">
            <span className="visually-hidden">Loading...</span>
          </div>
        </div>
      </AdminLayout>
    );
  }

  return (
    <AdminLayout
      title="Settings"
      subtitle="Configure CMS behavior and preferences"
      actions={
        <div className="d-flex align-items-center gap-2">
          <button className="btn btn-outline-secondary" onClick={handleReset}>
            <i className="bi bi-arrow-counterclockwise me-1"></i>
            Reset All
          </button>
          <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
            {saving ? (
              <>
                <span className="spinner-border spinner-border-sm me-2" role="status"></span>
                Saving...
              </>
            ) : (
              <>
                <i className="bi bi-floppy me-1"></i>
                Save Settings
              </>
            )}
          </button>
        </div>
      }
    >
      {/* Success Message */}
      {successMessage && (
        <div className="alert alert-success alert-dismissible fade show mb-4" role="alert">
          <i className="bi bi-check-circle me-2"></i>
          {successMessage}
          <button
            type="button"
            className="btn-close"
            onClick={() => setSuccessMessage(null)}
            aria-label="Close"
          ></button>
        </div>
      )}

      <div className="d-flex gap-4" style={{ minHeight: "500px" }}>
        {/* Categories Sidebar */}
        <div
          className="flex-shrink-0"
          style={{ width: "220px" }}
        >
          <nav className="nav nav-pills flex-column gap-1">
            {[
              ...BASE_CATEGORIES,
              ...(userRole === "SUPER_ADMIN"
                ? [
                    { id: "cms-updates" as SettingsCategory, label: "CMS Updates", icon: "bi-arrow-up-circle" },
                  ]
                : []),
            ].map((cat) => (
              <button
                key={cat.id}
                onClick={() => setActiveCategory(cat.id)}
                className={`nav-link d-flex align-items-center gap-2 text-start ${
                  activeCategory === cat.id ? "active" : "link-body-emphasis"
                }`}
                style={{
                  padding: "0.5rem 0.75rem",
                  fontSize: "0.875rem",
                  borderRadius: "0.375rem",
                  border: "none",
                  background: activeCategory === cat.id ? undefined : "transparent",
                }}
              >
                <i className={`bi ${cat.icon}`} style={{ width: "18px" }}></i>
                {cat.label}
              </button>
            ))}
          </nav>
        </div>

        {/* Content Area */}
        <div className="flex-grow-1" style={{ minWidth: 0 }}>
          {/* Site */}
          {activeCategory === "site" && (
            <div>
              <h5 className="fw-semibold mb-4">
                <i className="bi bi-globe2 me-2 text-primary"></i>
                Site
              </h5>

              <div className="card shadow-sm">
                <div className="card-body">
                  <div className="d-flex align-items-start justify-content-between gap-3">
                    <div className="flex-grow-1">
                      <div className="d-flex align-items-center gap-2 mb-1">
                        <strong>Maintenance Mode</strong>
                        {maintenanceEnabled && (
                          <span className="badge bg-warning text-dark">Active</span>
                        )}
                      </div>
                      <div className="form-text mb-0">
                        When enabled, all public-facing pages show a maintenance screen.
                        The admin panel remains fully accessible.
                      </div>
                    </div>
                    <div className="flex-shrink-0">
                      {maintenanceLoading ? (
                        <span className="spinner-border spinner-border-sm text-secondary" />
                      ) : (
                        <button
                          className={`btn btn-sm fw-semibold px-3 ${maintenanceEnabled ? "btn-warning" : "btn-outline-secondary"}`}
                          disabled={maintenanceSaving}
                          onClick={() => handleToggleMaintenance(!maintenanceEnabled)}
                        >
                          {maintenanceSaving ? (
                            <span className="spinner-border spinner-border-sm" />
                          ) : maintenanceEnabled ? (
                            <><i className="bi bi-toggle-on me-1" />On — Click to Disable</>
                          ) : (
                            <><i className="bi bi-toggle-off me-1" />Off — Click to Enable</>
                          )}
                        </button>
                      )}
                    </div>
                  </div>

                  {maintenanceMsg && (
                    <div className={`alert py-2 small mt-3 mb-0 ${maintenanceEnabled ? "alert-warning" : "alert-success"}`}>
                      <i className={`bi ${maintenanceEnabled ? "bi-cone-striped" : "bi-check-circle"} me-2`}></i>
                      {maintenanceMsg}
                    </div>
                  )}

                  {maintenanceEnabled && (
                    <div className="alert alert-warning py-2 small mt-3 mb-0">
                      <i className="bi bi-exclamation-triangle-fill me-2"></i>
                      <strong>Site is in maintenance mode.</strong> Visitors see the maintenance page.
                      Disable this toggle when your site is ready.
                    </div>
                  )}
                </div>
              </div>

              {/* ── Maintenance Template Picker ── */}
              <div className="card shadow-sm mt-3">
                <div className="card-body">
                  <div className="d-flex align-items-start justify-content-between gap-3 mb-3">
                    <div>
                      <strong>Maintenance Page Template</strong>
                      <div className="form-text mb-0">
                        Choose what visitors see during maintenance. The logo from Site Config is shown on all templates.
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm btn-outline-secondary flex-shrink-0"
                      onClick={handlePreviewMaintenance}
                    >
                      <i className="bi bi-eye me-1" />
                      Preview
                    </button>
                  </div>

                  <div className="row g-3 mb-3">
                    {/* Plain */}
                    <div className="col-sm-4">
                      <button
                        type="button"
                        className={`w-100 p-0 border rounded-2 overflow-hidden text-start ${maintenanceTemplate === "plain" ? "border-primary border-2" : "border-secondary-subtle"}`}
                        style={{ background: "none", cursor: "pointer" }}
                        onClick={() => handleSaveMaintenanceTemplate("plain")}
                        disabled={maintenanceSaving}
                      >
                        {/* Mini preview */}
                        <div style={{ background: "#0d1117", padding: "16px 12px", height: 80, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 6 }}>
                          <div style={{ width: 28, height: 28, borderRadius: "50%", border: "2px solid #4d9fff", display: "flex", alignItems: "center", justifyContent: "center" }}>
                            <div style={{ width: 10, height: 10, borderRadius: "50%", background: "#4d9fff" }} />
                          </div>
                          <div style={{ width: 60, height: 6, background: "#f0f0f0", borderRadius: 3 }} />
                          <div style={{ width: 40, height: 3, background: "#4d9fff", borderRadius: 2 }} />
                        </div>
                        <div className="px-2 py-2 d-flex align-items-center gap-2">
                          {maintenanceTemplate === "plain" && <i className="bi bi-check-circle-fill text-primary" />}
                          <span className="small fw-semibold">Plain</span>
                          <span className="badge bg-secondary-subtle text-secondary ms-auto" style={{ fontSize: "0.65rem" }}>Default</span>
                        </div>
                      </button>
                    </div>

                    {/* Construction */}
                    <div className="col-sm-4">
                      <button
                        type="button"
                        className={`w-100 p-0 border rounded-2 overflow-hidden text-start ${maintenanceTemplate === "construction" ? "border-primary border-2" : "border-secondary-subtle"}`}
                        style={{ background: "none", cursor: "pointer" }}
                        onClick={() => handleSaveMaintenanceTemplate("construction")}
                        disabled={maintenanceSaving}
                      >
                        {/* Mini preview */}
                        <div style={{ background: "#0f0f0f", padding: "10px 12px", height: 80, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 4 }}>
                          <div style={{ width: "100%", height: 6, background: "repeating-linear-gradient(-45deg,#78BE20 0,#78BE20 5px,#111 5px,#111 10px)", borderRadius: 2 }} />
                          <div style={{ display: "flex", gap: 8, alignItems: "flex-end", margin: "4px 0" }}>
                            <div style={{ width: 22, height: 16, background: "#f59e0b", borderRadius: "3px 2px 0 0" }} />
                            <div style={{ width: 34, height: 20, background: "#53565A", borderRadius: "8px 14px 14px 8px" }} />
                          </div>
                          <div style={{ width: "100%", height: 6, background: "repeating-linear-gradient(-45deg,#78BE20 0,#78BE20 5px,#111 5px,#111 10px)", borderRadius: 2 }} />
                        </div>
                        <div className="px-2 py-2 d-flex align-items-center gap-2">
                          {maintenanceTemplate === "construction" && <i className="bi bi-check-circle-fill text-primary" />}
                          <span className="small fw-semibold">Construction</span>
                        </div>
                      </button>
                    </div>

                    {/* Custom */}
                    <div className="col-sm-4">
                      <button
                        type="button"
                        className={`w-100 p-0 border rounded-2 overflow-hidden text-start ${maintenanceTemplate === "custom" ? "border-primary border-2" : "border-secondary-subtle"}`}
                        style={{ background: "none", cursor: "pointer" }}
                        onClick={() => handleSaveMaintenanceTemplate("custom")}
                        disabled={maintenanceSaving}
                      >
                        {/* Mini preview */}
                        <div style={{ background: maintenanceCustomImage ? `url(${maintenanceCustomImage}) center/cover` : "#1a1a1a", padding: "16px 12px", height: 80, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 5 }}>
                          <div style={{ background: "rgba(0,0,0,0.55)", padding: "4px 8px", borderRadius: 4, display: "flex", alignItems: "center", gap: 4 }}>
                            <i className="bi bi-image" style={{ color: "#fff", fontSize: "0.7rem" }} />
                            <div style={{ width: 30, height: 4, background: "#fff", borderRadius: 2, opacity: 0.7 }} />
                          </div>
                          <div style={{ width: 50, height: 5, background: "rgba(255,255,255,0.8)", borderRadius: 2 }} />
                        </div>
                        <div className="px-2 py-2 d-flex align-items-center gap-2">
                          {maintenanceTemplate === "custom" && <i className="bi bi-check-circle-fill text-primary" />}
                          <span className="small fw-semibold">Custom Image</span>
                        </div>
                      </button>
                    </div>

                    {/* Standalone Page template */}
                    <div className="col-sm-4">
                      <button
                        type="button"
                        className={`w-100 p-0 border rounded-2 overflow-hidden text-start ${maintenanceTemplate === "page" ? "border-primary border-2" : "border-secondary-subtle"}`}
                        style={{ background: "none", cursor: "pointer" }}
                        onClick={() => handleSaveMaintenanceTemplate("page")}
                        disabled={maintenanceSaving}
                      >
                        <div style={{ background: "#0f172a", padding: "16px 12px", height: 80, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 6 }}>
                          <i className="bi bi-file-earmark-code" style={{ color: "#fff", fontSize: "1.2rem" }} />
                          <div style={{ width: 46, height: 5, background: "rgba(255,255,255,0.8)", borderRadius: 2 }} />
                        </div>
                        <div className="px-2 py-2 d-flex align-items-center gap-2">
                          {maintenanceTemplate === "page" && <i className="bi bi-check-circle-fill text-primary" />}
                          <span className="small fw-semibold">Standalone Page</span>
                        </div>
                      </button>
                    </div>
                  </div>

                  {/* Standalone page picker — shown when "Standalone Page" is selected */}
                  {maintenanceTemplate === "page" && (
                    <div className="mt-3">
                      <label className="form-label small fw-semibold">Maintenance page</label>
                      <select
                        className="form-select form-select-sm"
                        value={maintenancePageSlug}
                        onChange={(e) => handleSaveMaintenanceTemplate("page", { pageSlug: e.target.value })}
                        disabled={maintenanceSaving}
                      >
                        <option value="">— choose a standalone page —</option>
                        {standalonePages.map((p) => (
                          <option key={p.slug} value={p.slug}>{p.title} (/{p.slug})</option>
                        ))}
                      </select>
                      <div className="form-text">
                        Pick a Standalone page (e.g. your &ldquo;Sonic Coming Soon&rdquo; template → <strong>Use as Page</strong> first). It renders full-screen to visitors while maintenance mode is on; admins and <code>/admin</code> stay accessible.
                      </div>
                    </div>
                  )}

                  {/* Light / Dark toggle */}
                  <div className="d-flex align-items-center gap-2 mt-3">
                    <span className="small fw-semibold text-muted">Colour Scheme:</span>
                    <div className="btn-group btn-group-sm">
                      <button
                        type="button"
                        className={`btn ${maintenanceScheme === "light" ? "btn-primary" : "btn-outline-secondary"}`}
                        onClick={() => {
                          setMaintenanceScheme("light");
                          handleSaveMaintenanceTemplate(maintenanceTemplate, { colorScheme: "light" });
                        }}
                        disabled={maintenanceSaving}
                      >
                        <i className="bi bi-sun me-1" />Light
                      </button>
                      <button
                        type="button"
                        className={`btn ${maintenanceScheme === "dark" ? "btn-primary" : "btn-outline-secondary"}`}
                        onClick={() => {
                          setMaintenanceScheme("dark");
                          handleSaveMaintenanceTemplate(maintenanceTemplate, { colorScheme: "dark" });
                        }}
                        disabled={maintenanceSaving}
                      >
                        <i className="bi bi-moon me-1" />Dark
                      </button>
                    </div>
                  </div>

                  {/* Colour pickers — only shown when construction is selected */}
                  {maintenanceTemplate === "construction" && (
                    <div className="mt-2 p-3 rounded border" style={{ background: "rgba(0,0,0,0.02)" }}>
                      <div className="small fw-semibold mb-2">Brand Colours</div>
                      <div className="row g-3">
                        {[
                          { label: "Primary", value: maintenancePrimary, setter: setMaintenancePrimary, hint: "Pantone 2290 C" },
                          { label: "Dark",    value: maintenanceDark,    setter: setMaintenanceDark,    hint: "Cool Gray 11 C" },
                          { label: "Light",   value: maintenanceLight,   setter: setMaintenanceLight,   hint: "Cool Gray 4 C" },
                        ].map(({ label, value, setter, hint }) => (
                          <div className="col-sm-4" key={label}>
                            <label className="form-label small fw-semibold mb-1">{label}</label>
                            <div className="d-flex gap-2 align-items-center">
                              <input
                                type="color"
                                className="form-control form-control-color flex-shrink-0"
                                style={{ width: 40, height: 34, padding: 2 }}
                                value={value}
                                onChange={(e) => setter(e.target.value)}
                              />
                              <input
                                type="text"
                                className="form-control form-control-sm"
                                maxLength={7}
                                value={value}
                                onChange={(e) => {
                                  const v = e.target.value;
                                  if (/^#[0-9a-fA-F]{0,6}$/.test(v)) setter(v);
                                }}
                              />
                            </div>
                            <div className="form-text">{hint}</div>
                          </div>
                        ))}
                      </div>
                      <button
                        className="btn btn-sm btn-primary mt-3"
                        onClick={() => handleSaveMaintenanceTemplate("construction", {
                          primaryColor: maintenancePrimary,
                          darkColor:    maintenanceDark,
                          lightColor:   maintenanceLight,
                        })}
                        disabled={maintenanceSaving}
                      >
                        {maintenanceSaving
                          ? <span className="spinner-border spinner-border-sm" />
                          : <><i className="bi bi-palette me-1" />Save Colours</>}
                      </button>
                    </div>
                  )}

                  {/* Custom image URL input — only shown when custom is selected */}
                  {maintenanceTemplate === "custom" && (
                    <div className="mt-2">
                      <label className="form-label small fw-semibold">Background Image URL</label>
                      <div className="d-flex gap-2">
                        <input
                          type="text"
                          className="form-control form-control-sm"
                          placeholder="https://... or /uploads/your-image.jpg"
                          value={maintenanceCustomImage}
                          onChange={(e) => setMaintenanceCustomImage(e.target.value)}
                        />
                        <button
                          type="button"
                          className="btn btn-sm btn-outline-secondary flex-shrink-0"
                          onClick={() => setShowMediaPicker("maintenance")}
                          title="Browse Media Library"
                        >
                          <i className="bi bi-folder2-open" />
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-outline-primary flex-shrink-0"
                          onClick={() => setShowMediaUpload("maintenance")}
                          title="Upload New Image"
                        >
                          <i className="bi bi-cloud-arrow-up" />
                        </button>
                        <button
                          className="btn btn-sm btn-primary flex-shrink-0"
                          onClick={() => handleSaveMaintenanceTemplate("custom", { customImage: maintenanceCustomImage })}
                          disabled={maintenanceSaving}
                        >
                          Save
                        </button>
                      </div>
                      {showHelp && <HelpTip>Browse the Media Library or paste a URL. Recommended: 1920×1080 or larger.</HelpTip>}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Brand */}
          {activeCategory === "brand" && (
            <div>
              <h5 className="fw-semibold mb-4">
                <i className="bi bi-brush me-2 text-primary"></i>
                Brand Identity
              </h5>
              <p className="text-muted mb-3" style={{ fontSize: 13 }}>
                Configure your site&apos;s colours, typography, spacing, and borders. Changes apply globally across all pages, sections, and Volt designs.
              </p>
              <BrandTokenEditor />
            </div>
          )}

          {/* UI Preferences */}
          {activeCategory === "ui" && (
            <div>
              <h5 className="fw-semibold mb-4">
                <i className="bi bi-palette me-2 text-primary"></i>
                UI Preferences
              </h5>

              <div className="card shadow-sm">
                <div className="card-body">
                  <div className="mb-4">
                    <div className="form-check form-switch">
                      <input
                        className="form-check-input"
                        type="checkbox"
                        id="showInfoBanners"
                        checked={settings.showInfoBanners}
                        onChange={(e) =>
                          setSettings({ ...settings, showInfoBanners: e.target.checked })
                        }
                      />
                      <label className="form-check-label" htmlFor="showInfoBanners">
                        Show info banners
                      </label>
                    </div>
                    <div className="form-text">Display helpful info banners on CMS pages</div>
                  </div>

                  <div className="mb-4">
                    <div className="form-check form-switch">
                      <input
                        className="form-check-input"
                        type="checkbox"
                        id="showHelpTips"
                        checked={settings.showHelpTips}
                        onChange={(e) =>
                          setSettings({ ...settings, showHelpTips: e.target.checked })
                        }
                      />
                      <label className="form-check-label" htmlFor="showHelpTips">
                        Show help tips
                      </label>
                    </div>
                    <div className="form-text">Display contextual help tips throughout the CMS</div>
                  </div>

                  <div className="mb-4">
                    <div className="form-check form-switch">
                      <input
                        className="form-check-input"
                        type="checkbox"
                        id="compactView"
                        checked={settings.compactView}
                        onChange={(e) =>
                          setSettings({ ...settings, compactView: e.target.checked })
                        }
                      />
                      <label className="form-check-label" htmlFor="compactView">
                        Compact view
                      </label>
                    </div>
                    <div className="form-text">Use a more compact layout with smaller spacing</div>
                  </div>

                  <hr />

                  <div className="d-flex justify-content-between align-items-center">
                    <div>
                      <strong>Dismissed Banners</strong>
                      <div className="form-text mb-0">
                        {settings.dismissedBanners.length} banner(s) dismissed
                      </div>
                    </div>
                    <button
                      className="btn btn-sm btn-outline-secondary"
                      onClick={handleRestoreBanners}
                      disabled={settings.dismissedBanners.length === 0}
                    >
                      <i className="bi bi-arrow-repeat me-1"></i>
                      Restore All
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Editor Preferences */}
          {activeCategory === "editor" && (
            <div>
              <h5 className="fw-semibold mb-4">
                <i className="bi bi-pencil-square me-2 text-success"></i>
                Editor Preferences
              </h5>

              <div className="card shadow-sm">
                <div className="card-body">
                  <div className="mb-4">
                    <div className="form-check form-switch">
                      <input
                        className="form-check-input"
                        type="checkbox"
                        id="autoSaveEnabled"
                        checked={settings.autoSaveEnabled}
                        onChange={(e) =>
                          setSettings({ ...settings, autoSaveEnabled: e.target.checked })
                        }
                      />
                      <label className="form-check-label" htmlFor="autoSaveEnabled">
                        Enable auto-save
                      </label>
                    </div>
                    <div className="form-text">Automatically save changes while editing</div>
                    {showHelp && <HelpTip>Automatically saves your work at the set interval</HelpTip>}
                  </div>

                  {settings.autoSaveEnabled && (
                    <div className="mb-4 ms-4">
                      <label className="form-label small">Auto-save interval</label>
                      <select
                        className="form-select form-select-sm"
                        value={settings.autoSaveIntervalMs}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            autoSaveIntervalMs: parseInt(e.target.value),
                          })
                        }
                        style={{ maxWidth: "200px" }}
                      >
                        <option value={15000}>15 seconds</option>
                        <option value={30000}>30 seconds</option>
                        <option value={60000}>1 minute</option>
                        <option value={120000}>2 minutes</option>
                        <option value={300000}>5 minutes</option>
                      </select>
                    </div>
                  )}

                  <div className="mb-0">
                    <div className="form-check form-switch">
                      <input
                        className="form-check-input"
                        type="checkbox"
                        id="confirmBeforeDelete"
                        checked={settings.confirmBeforeDelete}
                        onChange={(e) =>
                          setSettings({ ...settings, confirmBeforeDelete: e.target.checked })
                        }
                      />
                      <label className="form-check-label" htmlFor="confirmBeforeDelete">
                        Confirm before delete
                      </label>
                    </div>
                    <div className="form-text">Show confirmation dialog before deleting items</div>
                    {showHelp && <HelpTip>Shows a confirmation dialog before deleting items</HelpTip>}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Preview Preferences */}
          {activeCategory === "preview" && (
            <div>
              <h5 className="fw-semibold mb-4">
                <i className="bi bi-eye me-2 text-info"></i>
                Preview Preferences
              </h5>

              <div className="card shadow-sm">
                <div className="card-body">
                  <div className="mb-0">
                    <div className="form-check form-switch">
                      <input
                        className="form-check-input"
                        type="checkbox"
                        id="previewInNewTab"
                        checked={settings.previewInNewTab}
                        onChange={(e) =>
                          setSettings({ ...settings, previewInNewTab: e.target.checked })
                        }
                      />
                      <label className="form-check-label" htmlFor="previewInNewTab">
                        Open preview in new tab
                      </label>
                    </div>
                    <div className="form-text">
                      When clicking Preview, open the page in a new browser tab
                    </div>
                    {showHelp && <HelpTip>Opens page previews in a new browser tab instead of inline</HelpTip>}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Scroll Behavior */}
          {activeCategory === "scroll" && (
            <div>
              <h5 className="fw-semibold mb-4">
                <i className="bi bi-arrows-vertical me-2 text-purple"></i>
                Scroll Behavior
              </h5>

              <div className="card shadow-sm">
                <div className="card-body">
                  <div className="mb-4">
                    <div className="form-check form-switch">
                      <input
                        className="form-check-input"
                        type="checkbox"
                        id="scrollSnapEnabled"
                        checked={settings.scrollSnapEnabled}
                        onChange={(e) => {
                          const enabled = e.target.checked;
                          setSettings({ ...settings, scrollSnapEnabled: enabled });
                          saveCMSSettings({ scrollSnapEnabled: enabled });
                        }}
                      />
                      <label className="form-check-label fw-semibold" htmlFor="scrollSnapEnabled">
                        Enable Section Snapping
                      </label>
                    </div>
                    <div className="form-text">
                      <i className="bi bi-magnet me-1"></i>
                      Uses CSS scroll-snap to lock each section to the viewport when scrolling.
                      Disable for traditional free-scroll behavior.
                    </div>
                    {showHelp && <HelpTip>Sections snap into view when scrolling on the public site</HelpTip>}
                  </div>

                  <hr />

                  <div className="mb-4">
                    <label className="form-label fw-semibold">
                      Snap Mode
                      {!settings.scrollSnapEnabled && (
                        <span className="badge rounded-pill text-secondary border border-secondary-subtle ms-2">
                          Disabled
                        </span>
                      )}
                    </label>
                    {settings.scrollSnapEnabled ? (
                      <>
                        <div className="d-flex flex-column gap-2">
                          <div className="form-check">
                            <input
                              className="form-check-input"
                              type="radio"
                              name="scrollSnapMode"
                              id="snapMandatory"
                              checked={settings.scrollSnapMode !== "proximity"}
                              onChange={() => {
                                setSettings({ ...settings, scrollSnapMode: "mandatory" });
                                saveCMSSettings({ scrollSnapMode: "mandatory" });
                              }}
                            />
                            <label className="form-check-label" htmlFor="snapMandatory">
                              <strong>Mandatory</strong>
                              <span className="text-muted ms-1">— Always snaps to nearest section</span>
                            </label>
                          </div>
                          <div className="form-check">
                            <input
                              className="form-check-input"
                              type="radio"
                              name="scrollSnapMode"
                              id="snapProximity"
                              checked={settings.scrollSnapMode === "proximity"}
                              onChange={() => {
                                setSettings({ ...settings, scrollSnapMode: "proximity" });
                                saveCMSSettings({ scrollSnapMode: "proximity" });
                              }}
                            />
                            <label className="form-check-label" htmlFor="snapProximity">
                              <strong>Proximity</strong>
                              <span className="text-muted ms-1">— Snaps only when close to a section edge</span>
                            </label>
                          </div>
                        </div>
                        <div className="form-text mt-2">
                          <i className="bi bi-lightning-charge me-1 text-warning"></i>
                          Changes apply instantly — refresh the landing page to see the effect.
                        </div>
                        {showHelp && <HelpTip>Mandatory: always snaps. Proximity: snaps only when close to a section boundary</HelpTip>}
                      </>
                    ) : (
                      <div className="alert alert-secondary py-2 small mb-0">
                        <i className="bi bi-info-circle me-2"></i>
                        Enable section snapping above to configure the snap mode.
                      </div>
                    )}
                  </div>

                  <hr />

                  <div className="mb-0">
                    <label className="form-label fw-semibold">How It Works</label>
                    <div className="alert alert-light border py-2 small mb-0">
                      <i className="bi bi-lightbulb me-2 text-warning"></i>
                      <strong>CSS Scroll Snap</strong> — Each section on the landing page occupies the full
                      viewport height. When scrolling, the browser automatically snaps to the nearest section
                      boundary. The hero, all content sections, and the footer each snap independently.
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Backup & Restore */}
          {activeCategory === "data" && <BackupRestore />}

          {/* ── Email & SMTP ──────────────────────────────────────────────── */}
          {activeCategory === "email" && (
            <div>
              <h5 className="mb-1">Email & SMTP</h5>
              <p className="text-muted small mb-4">
                Configure your SMTP server for sending OTP verification codes and receiving
                form/CTA submission notifications.
              </p>

              {emailSuccess && (
                <div className="alert alert-success py-2 mb-3">{emailSuccess}</div>
              )}
              {emailError && (
                <div className="alert alert-danger py-2 mb-3">{emailError}</div>
              )}
              {userRole !== "SUPER_ADMIN" && (
                <div className="alert alert-warning py-2 mb-3">
                  Only a Super Admin can change email settings.
                </div>
              )}

              {/* Non-SUPER_ADMIN: every input and button in this tab is disabled (saving is SUPER_ADMIN only) */}
              <fieldset disabled={userRole !== "SUPER_ADMIN"}>
              <div className="card mb-4">
                <div className="card-header fw-semibold">SMTP Server</div>
                <div className="card-body">
                  <div className="row g-3">
                    <div className="col-md-8">
                      <label className="form-label">SMTP Host</label>
                      <input
                        type="text"
                        className="form-control"
                        placeholder="smtp.gmail.com"
                        value={emailSettings.smtp_host}
                        onChange={(e) =>
                          setEmailSettings({ ...emailSettings, smtp_host: e.target.value })
                        }
                      />
                      {showHelp && <HelpTip>Your email provider&apos;s SMTP server address (e.g. smtp.gmail.com)</HelpTip>}
                    </div>
                    <div className="col-md-4">
                      <label className="form-label">Port</label>
                      <input
                        type="number"
                        className="form-control"
                        placeholder="587"
                        value={emailSettings.smtp_port}
                        onChange={(e) =>
                          setEmailSettings({ ...emailSettings, smtp_port: e.target.value })
                        }
                      />
                      {showHelp && <HelpTip>Common ports: 587 (TLS), 465 (SSL), 25 (unencrypted)</HelpTip>}
                    </div>
                    <div className="col-md-6">
                      <label className="form-label">Username</label>
                      <input
                        type="text"
                        className="form-control"
                        placeholder="you@gmail.com"
                        value={emailSettings.smtp_user}
                        onChange={(e) =>
                          setEmailSettings({ ...emailSettings, smtp_user: e.target.value })
                        }
                      />
                      {showHelp && <HelpTip>Usually your email address</HelpTip>}
                    </div>
                    <div className="col-md-6">
                      <label className="form-label">Password</label>
                      <input
                        type="password"
                        className="form-control"
                        placeholder={emailSettings.smtp_pass === "••••••••" ? "••••••••" : "App password"}
                        value={emailSettings.smtp_pass === "••••••••" ? "" : emailSettings.smtp_pass}
                        onChange={(e) =>
                          setEmailSettings({ ...emailSettings, smtp_pass: e.target.value })
                        }
                      />
                      <div className="form-text">For Gmail, use an App Password (not your account password)</div>
                    </div>
                    <div className="col-md-8">
                      <label className="form-label">From Address</label>
                      <input
                        type="email"
                        className="form-control"
                        placeholder="noreply@yourdomain.com"
                        value={emailSettings.smtp_from}
                        onChange={(e) =>
                          setEmailSettings({ ...emailSettings, smtp_from: e.target.value })
                        }
                      />
                      <div className="form-text">Display name in sent emails</div>
                    </div>
                    <div className="col-md-4 d-flex align-items-end">
                      <div className="form-check form-switch mb-2">
                        <input
                          type="checkbox"
                          className="form-check-input"
                          id="smtp-secure"
                          checked={emailSettings.smtp_secure === "true"}
                          onChange={(e) =>
                            setEmailSettings({
                              ...emailSettings,
                              smtp_secure: e.target.checked ? "true" : "false",
                            })
                          }
                        />
                        <label className="form-check-label" htmlFor="smtp-secure">
                          Use SSL (port 465)
                        </label>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div className="card mb-4">
                <div className="card-header fw-semibold">Notification Email</div>
                <div className="card-body">
                  <label className="form-label">Admin Notification Email</label>
                  <input
                    type="email"
                    className="form-control"
                    placeholder="admin@yourdomain.com"
                    value={emailSettings.admin_email}
                    onChange={(e) =>
                      setEmailSettings({ ...emailSettings, admin_email: e.target.value })
                    }
                  />
                  <div className="form-text">
                    All CTA and form page submissions will be forwarded to this address.
                  </div>
                  {showHelp && <HelpTip>Receives form submissions and system notifications</HelpTip>}

                  <label className="form-label mt-3">SEO Alert Email</label>
                  <input
                    type="email"
                    className="form-control"
                    placeholder="developer@yourdomain.com"
                    value={emailSettings.seo_alert_email}
                    onChange={(e) =>
                      setEmailSettings({ ...emailSettings, seo_alert_email: e.target.value })
                    }
                  />
                  <div className="form-text">
                    Where SEO regression alerts are sent. Leave blank to use the Admin Email.
                  </div>
                </div>
              </div>

              <div className="card mb-4">
                <div className="card-header fw-semibold">Form Verification</div>
                <div className="card-body">
                  <div className="form-check form-switch mb-2">
                    <input
                      type="checkbox"
                      className="form-check-input"
                      id="forms-require-email-code"
                      aria-describedby="forms-require-email-code-help"
                      checked={emailSettings.forms_require_email_code === "true"}
                      onChange={(e) =>
                        setEmailSettings({
                          ...emailSettings,
                          forms_require_email_code: e.target.checked ? "true" : "false",
                        })
                      }
                    />
                    <label className="form-check-label" htmlFor="forms-require-email-code">
                      Require emailed code on all forms
                    </label>
                  </div>
                  <div className="form-text" id="forms-require-email-code-help">
                    Off by default. When this is on:
                    <ul className="mb-0 mt-1 ps-3">
                      <li>Every form needs a code that is emailed to the visitor before it can be sent.</li>
                      <li>The keypad check is turned off.</li>
                      <li>
                        Forms without an email field, including embedded forms on custom HTML pages,
                        will not be able to submit.
                      </li>
                      <li>
                        It relies on outgoing email working. Use Test Connection below before you turn it on.
                      </li>
                    </ul>
                    Applies to the contact section form, form pages and embedded forms. The contact block
                    inside Flexible sections, the coverage map enquiry and the calculator quote request are
                    not covered. Click Save Email Settings below to apply the change.
                  </div>
                </div>
              </div>

              {/* Email Appearance */}
              <div className="card mb-4">
                <div className="card-header d-flex align-items-center justify-content-between fw-semibold">
                  <span>Email Appearance</span>
                  <span className="badge bg-primary-subtle text-primary fw-normal" style={{ fontSize: '11px' }}>
                    Auto-branded from theme
                  </span>
                </div>
                <div className="card-body">
                  <p className="text-muted small mb-3">
                    Brand colors and logo are applied automatically from your theme settings. Customise the text content below.
                  </p>
                  <div className="row g-3 mb-3">
                    <div className="col-6">
                      <div className="form-check form-switch">
                        <input
                          className="form-check-input"
                          type="checkbox"
                          id="email-show-logo"
                          checked={emailAppearance.showLogo}
                          onChange={(e) => setEmailAppearance({ ...emailAppearance, showLogo: e.target.checked })}
                        />
                        <label className="form-check-label small" htmlFor="email-show-logo">
                          Show logo in emails
                        </label>
                      </div>
                    </div>
                    <div className="col-6">
                      <div className="form-check form-switch">
                        <input
                          className="form-check-input"
                          type="checkbox"
                          id="email-show-name"
                          checked={emailAppearance.showCompanyName}
                          onChange={(e) => setEmailAppearance({ ...emailAppearance, showCompanyName: e.target.checked })}
                        />
                        <label className="form-check-label small" htmlFor="email-show-name">
                          Show company name in header
                        </label>
                      </div>
                    </div>
                  </div>
                  <div className="row g-3 mb-3">
                    <div className="col-md-5">
                      <label className="form-label small fw-medium">Email subject prefix</label>
                      <input
                        type="text"
                        className="form-control form-control-sm"
                        value={emailAppearance.subjectPrefix}
                        onChange={(e) => setEmailAppearance({ ...emailAppearance, subjectPrefix: e.target.value })}
                      />
                      <div className="form-text">e.g. &quot;New enquiry — Contact Us&quot;</div>
                    </div>
                    <div className="col-md-7">
                      <label className="form-label small fw-medium">Header tagline</label>
                      <input
                        type="text"
                        className="form-control form-control-sm"
                        value={emailAppearance.headerTagline}
                        onChange={(e) => setEmailAppearance({ ...emailAppearance, headerTagline: e.target.value })}
                      />
                      <div className="form-text">Shown below company name in the email header</div>
                    </div>
                  </div>
                  <div className="mb-3">
                    <label className="form-label small fw-medium">Footer text</label>
                    <input
                      type="text"
                      className="form-control form-control-sm"
                      value={emailAppearance.footerText}
                      onChange={(e) => setEmailAppearance({ ...emailAppearance, footerText: e.target.value })}
                    />
                  </div>
                  <EmailAppearanceSettings
                    value={emailAppearance}
                    onChange={(c) => setEmailAppearance({ ...emailAppearance, ...c })}
                  />
                  <button
                    type="button"
                    className="btn btn-sm btn-outline-secondary"
                    onClick={handlePreviewEmail}
                    disabled={previewLoading}
                  >
                    {previewLoading ? (
                      <><span className="spinner-border spinner-border-sm me-1" />Generating…</>
                    ) : (
                      <><i className="bi bi-eye me-1" />Preview Email</>
                    )}
                  </button>
                </div>
              </div>

              <div className="d-flex gap-2">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={handleSaveEmail}
                  disabled={emailSaving}
                >
                  {emailSaving ? (
                    <>
                      <span className="spinner-border spinner-border-sm me-2" />
                      Saving…
                    </>
                  ) : (
                    <>
                      <i className="bi bi-floppy me-2"></i>
                      Save Email Settings
                    </>
                  )}
                </button>
                <button
                  type="button"
                  className="btn btn-outline-secondary"
                  onClick={handleTestEmail}
                  disabled={emailTesting || emailSaving}
                >
                  {emailTesting ? (
                    <>
                      <span className="spinner-border spinner-border-sm me-2" />
                      Sending test…
                    </>
                  ) : (
                    <>
                      <i className="bi bi-send me-2"></i>
                      Test Connection
                    </>
                  )}
                </button>
              </div>
              </fieldset>
            </div>
          )}

          {/* Google Integration */}
          {activeCategory === "google" && <GoogleSettingsTab />}

          {/* About */}
          {activeCategory === "about" && (
            <AboutSection />
          )}

          {/* CMS Updates (SUPER_ADMIN only) */}
          {activeCategory === "cms-updates" && userRole === "SUPER_ADMIN" && (
            <div>
              <h5 className="fw-semibold mb-4">
                <i className="bi bi-arrow-up-circle me-2 text-primary" />
                CMS Updates
              </h5>

              <div className="alert alert-info mb-4 small">
                <i className="bi bi-info-circle me-1" />
                Configure this CMS instance to receive updates from the master white-label-cms repo.
                The GitHub PAT is stored securely in the database and never exposed client-side.
              </div>

              {ghMsg && (
                <div className="alert alert-success alert-dismissible mb-3">
                  {ghMsg}
                  <button className="btn-close" onClick={() => setGhMsg(null)} />
                </div>
              )}
              {ghError && (
                <div className="alert alert-danger alert-dismissible mb-3">
                  {ghError}
                  <button className="btn-close" onClick={() => setGhError(null)} />
                </div>
              )}

              <div className="card shadow-sm mb-4">
                <div className="card-body vstack gap-3">
                  <h6 className="fw-semibold mb-0">GitHub Configuration</h6>

                  {/* PAT */}
                  <div>
                    <label className="form-label fw-medium">GitHub Personal Access Token</label>
                    <p className="form-text mt-0 mb-2">
                      Requires <code>repo</code> + <code>workflow</code> scopes. Used to trigger builds and check update status.
                    </p>
                    {ghConfig.githubPatSet && !showPat ? (
                      <div className="d-flex align-items-center gap-2">
                        <span className="form-control text-muted" style={{ maxWidth: 300 }}>
                          ●●●●●●●●●●●●●●●● {ghConfig.githubPatHint}
                        </span>
                        <button className="btn btn-sm btn-outline-secondary" onClick={() => setShowPat(true)}>
                          Change
                        </button>
                      </div>
                    ) : (
                      <div className="d-flex align-items-center gap-2">
                        <input
                          type="password"
                          className="form-control"
                          style={{ maxWidth: 400 }}
                          placeholder="ghp_xxxxxxxxxxxxxxxxxxxx"
                          value={ghPat}
                          onChange={e => setGhPat(e.target.value)}
                          autoComplete="new-password"
                        />
                        {showPat && (
                          <button className="btn btn-sm btn-outline-secondary" onClick={() => { setShowPat(false); setGhPat(""); }}>
                            Cancel
                          </button>
                        )}
                      </div>
                    )}
                    {showHelp && <HelpTip>Personal access token with repo and workflow scopes</HelpTip>}
                  </div>

                  {/* Repo owner + name */}
                  <div className="row g-3">
                    <div className="col-md-5">
                      <label className="form-label fw-medium">GitHub Repo Owner</label>
                      <input
                        type="text"
                        className="form-control"
                        placeholder="e.g. GavinHolder"
                        value={ghConfig.githubRepoOwner}
                        onChange={e => setGhConfig(c => ({ ...c, githubRepoOwner: e.target.value }))}
                      />
                      {showHelp && <HelpTip>GitHub username or organization that owns this client&apos;s repo</HelpTip>}
                    </div>
                    <div className="col-md-7">
                      <label className="form-label fw-medium">Repo Name</label>
                      <input
                        type="text"
                        className="form-control"
                        placeholder="e.g. my-company-cms"
                        value={ghConfig.githubRepoName}
                        onChange={e => setGhConfig(c => ({ ...c, githubRepoName: e.target.value }))}
                      />
                    </div>
                  </div>

                  {/* Workflow ID */}
                  <div>
                    <label className="form-label fw-medium">Workflow File</label>
                    <input
                      type="text"
                      className="form-control"
                      style={{ maxWidth: 260 }}
                      placeholder="deploy.yml"
                      value={ghConfig.githubWorkflowId}
                      onChange={e => setGhConfig(c => ({ ...c, githubWorkflowId: e.target.value }))}
                    />
                    <p className="form-text">The workflow filename in <code>.github/workflows/</code> that has <code>workflow_dispatch</code> trigger.</p>
                  </div>

                  {/* Update Channel */}
                  <div>
                    <label className="form-label fw-medium">Update Channel</label>
                    <select
                      className="form-select"
                      style={{ maxWidth: 280 }}
                      value={ghConfig.updateChannel}
                      onChange={e => {
                        const ch = e.target.value;
                        setGhConfig(c => {
                          // Auto-suggest upstream URL when switching channels
                          const base = c.upstreamVersionUrl
                            .replace(/\/public\/versions\/\w+\.json$/, "")
                            .replace(/\/public\/cms-version\.json$/, "");
                          const channelUrls: Record<string, string> = {
                            latest:       base ? `${base}/public/cms-version.json` : c.upstreamVersionUrl,
                            stable:       base ? `${base}/public/versions/stable.json` : c.upstreamVersionUrl,
                            lts:          base ? `${base}/public/versions/lts.json` : c.upstreamVersionUrl,
                            bugfix:       base ? `${base}/public/versions/bugfix.json` : c.upstreamVersionUrl,
                            experimental: base ? `${base}/public/versions/experimental.json` : c.upstreamVersionUrl,
                          };
                          return { ...c, updateChannel: ch, upstreamVersionUrl: channelUrls[ch] ?? c.upstreamVersionUrl };
                        });
                      }}
                    >
                      <option value="latest">Latest — every push to master (default)</option>
                      <option value="stable">Stable — manually tagged stable releases</option>
                      <option value="lts">LTS — long-term support releases</option>
                      <option value="bugfix">Bugfix — fix: commits only, no new features</option>
                      <option value="experimental">Experimental — cutting-edge, may be unstable</option>
                    </select>
                    <p className="form-text">
                      Controls which update stream this instance tracks.
                      Channels other than <em>Latest</em> require the master repo to publish channel manifest files.
                    </p>
                    {showHelp && <HelpTip>Controls which version stream this instance follows</HelpTip>}
                  </div>

                  {/* Upstream version URL */}
                  <div>
                    <label className="form-label fw-medium">Upstream Version URL</label>
                    <input
                      type="url"
                      className="form-control"
                      placeholder="https://raw.githubusercontent.com/GavinHolder/white-label-cms/main/public/cms-version.json"
                      value={ghConfig.upstreamVersionUrl}
                      onChange={e => setGhConfig(c => ({ ...c, upstreamVersionUrl: e.target.value }))}
                    />
                    <p className="form-text">Raw URL to the master repo&apos;s version manifest. Auto-updated when you change the channel above.</p>
                  </div>

                  {/* Verify results */}
                  {ghVerifyResults && (
                    <div className="border rounded p-3 bg-body-tertiary">
                      <p className="fw-semibold mb-2 small">Verification Results</p>
                      <div className="vstack gap-1">
                        {(["pat", "repo", "workflow", "upstream"] as const).map((key) => {
                          const labels: Record<string, string> = { pat: "GitHub PAT", repo: "Repository", workflow: "Workflow file", upstream: "Upstream version URL" };
                          const r = ghVerifyResults[key];
                          return (
                            <div key={key} className="d-flex align-items-start gap-2 small">
                              <i className={`bi ${r.ok ? "bi-check-circle-fill text-success" : "bi-x-circle-fill text-danger"} mt-1 flex-shrink-0`} />
                              <div>
                                <span className="fw-medium">{labels[key]}</span>
                                {" — "}
                                <span className={r.ok ? "text-success" : "text-danger"}>{r.detail}</span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="d-flex gap-2">
                    <button className="btn btn-outline-secondary" onClick={handleVerifyGhConfig} disabled={ghVerifying || ghSaving}>
                      {ghVerifying ? <><span className="spinner-border spinner-border-sm me-1" />Verifying...</> : <><i className="bi bi-shield-check me-1" />Test & Verify</>}
                    </button>
                    <button className="btn btn-primary" onClick={handleSaveGhConfig} disabled={ghSaving || ghVerifying}>
                      {ghSaving ? <><span className="spinner-border spinner-border-sm me-2" />Saving...</> : <><i className="bi bi-floppy me-1" />Save GitHub Config</>}
                    </button>
                  </div>
                </div>
              </div>

              {/* Quick action */}
              <div className="card shadow-sm">
                <div className="card-body d-flex align-items-center justify-content-between gap-3">
                  <div>
                    <strong>Manual Update Check</strong>
                    <p className="form-text mb-0">Force-check for a new version right now.</p>
                  </div>
                  <button
                    className="btn btn-outline-primary btn-sm"
                    onClick={async () => {
                      const res = await fetch("/api/admin/updates/check");
                      const d = await res.json();
                      setUpdateModalInfo(d);
                      setShowUpdateModal(true);
                    }}
                  >
                    <i className="bi bi-cloud-download me-1" />Check Now
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Update Modal */}
      <UpdateModal
        show={showUpdateModal}
        info={updateModalInfo}
        onClose={() => setShowUpdateModal(false)}
      />
      {/* Media Picker — shared by all image URL fields on this page */}
      <MediaPickerModal
        isOpen={showMediaPicker !== null}
        onClose={() => setShowMediaPicker(null)}
        filterType="image"
        onSelect={(url) => {
          if (showMediaPicker === "maintenance") {
            setMaintenanceCustomImage(url);
          }
          setShowMediaPicker(null);
        }}
      />
      <MediaUploadModal
        isOpen={showMediaUpload !== null}
        onClose={() => setShowMediaUpload(null)}
        acceptedTypes="image/*"
        onUploadComplete={(url) => {
          if (showMediaUpload === "maintenance") {
            setMaintenanceCustomImage(url);
          }
          setShowMediaUpload(null);
        }}
      />

      {/* Email Preview Modal */}
      {showEmailPreview && (
        <>
          <div
            className="modal-backdrop fade show"
            style={{ zIndex: 1110 }}
            onClick={() => setShowEmailPreview(false)}
          />
          <div
            className="modal fade show d-block"
            style={{ zIndex: 1115 }}
            role="dialog"
            aria-modal
          >
            <div className="modal-dialog modal-dialog-centered modal-lg">
              <div className="modal-content">
                <div className="modal-header">
                  <h5 className="modal-title">
                    <i className="bi bi-envelope me-2" />Email Preview
                  </h5>
                  <button
                    type="button"
                    className="btn-close"
                    onClick={() => setShowEmailPreview(false)}
                  />
                </div>
                <div className="modal-body p-0" style={{ height: '600px' }}>
                  <iframe
                    srcDoc={previewHtml}
                    style={{ width: '100%', height: '100%', border: 'none', borderRadius: '0 0 8px 8px' }}
                    title="Email preview"
                    sandbox="allow-same-origin"
                  />
                </div>
                <div className="modal-footer">
                  <span className="text-muted small me-auto">Sample data — colors pulled from your current theme</span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setShowEmailPreview(false)}
                  >
                    Close
                  </button>
                </div>
              </div>
            </div>
          </div>
        </>
      )}
    </AdminLayout>
  );
}
