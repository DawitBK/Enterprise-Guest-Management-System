"use client";

import { useState, useRef } from "react";
import { Upload, X, FileText, Loader2, CheckCircle2, AlertCircle, Download } from "lucide-react";
import { adminApi } from "@features/admin/api";
import { catalogApi } from "@features/catalog/api";
import { toast } from "sonner";
import { clsx } from "clsx";
import { PasswordConfirmModal } from "@shared/components/ui/PasswordConfirmModal";

interface ImportResult {
  success: boolean;
  email: string;
  row?: number;
  action?: "created" | "updated" | "unchanged";
  changes?: string[];
  notes?: string[];
  error?: string;
}

interface BulkUploadModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: () => void;
}

/**
 * BulkUploadModal
 * 
 * High-performance administrative tool for mass user provisioning.
 * Integrated with the enterprise design system using semantic tokens.
 */
export function BulkUploadModal({ isOpen, onClose, onSuccess }: BulkUploadModalProps) {
  const [file, setFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [results, setResults] = useState<ImportResult[] | null>(null);
  // The server refuses a file with any problem as a whole and lists every row to fix; nothing was imported when this is set.
  const [refusal, setRefusal] = useState<{ message: string; rows: { row: number; email: string; message: string }[] } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [isDragging, setIsDragging] = useState(false);
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);
  const [pendingAction, setPendingAction] = useState<{ type: 'download' | 'upload' } | null>(null);

  // Closing clears the last file and its outcome, so reopening the dialog starts clean.
  const close = () => {
    setFile(null);
    setResults(null);
    setRefusal(null);
    onClose();
  };

  if (!isOpen) return null;

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = () => {
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const droppedFile = e.dataTransfer.files?.[0];
    if (droppedFile) {
      setFile(droppedFile);
      setResults(null);
      setRefusal(null);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0];
    if (selectedFile) {
      setFile(selectedFile);
      setResults(null);
      setRefusal(null);
    }
  };

  const handleUpload = () => {
    if (!file) return;
    setPendingAction({ type: 'upload' });
    setIsConfirmOpen(true);
  };

  const executeUpload = async () => {
    setIsUploading(true);
    try {
      if (!file) return;
      // Loaded on demand — this modal's import site (BulkUploadModal is
      // often imported at the top of a page for a rarely-opened "Bulk
      // Import" button) previously pulled the whole xlsx library into every
      // such page's initial bundle regardless of whether it was ever used.
      const XLSX = await import("xlsx");
      const data = await file.arrayBuffer();
      const workbook = XLSX.read(data);
      const worksheet = workbook.Sheets[workbook.SheetNames[0]];
      const json = XLSX.utils.sheet_to_json(worksheet);

      if (!json.length) {
        throw new Error("The file appears to be empty.");
      }

      // Each column is read from its own heading and nothing is guessed from another cell: a name worked out from "any cell with two words"
      // could be an office or a company, and a role defaulted to "host" made a bookable host out of a blank cell. A new person's blank name
      // becomes the first part of the e-mail address on the server; a blank role is refused there for a new person.
      const mappedRows = json.map((row: any) => {
        const values = Object.values(row).map(v => String(v).trim());
        const email = row["Email Address"] || row.email || values.find(v => v.includes('@'));
        return {
          full_name: row["Full Name"] || row.full_name || row.name,
          email: email,
          roles: row["Roles (comma separated)"] || row.roles,
          office_name: row["Office Name"] || row.office_name,
          department_name: row["Department Name"] || row.department_name,
          services: row["Services (comma separated)"] || row.services,
          company: row["Company (Guests Only)"] || row.company,
          government_id: row["ID Number (Guests Only)"] || row.government_id,
        };
      });

      if (!mappedRows[0].email) {
        throw new Error("Invalid file format. 'Email Address' column is required.");
      }

      const importResults: ImportResult[] = await adminApi.bulkImport(mappedRows);
      setRefusal(null);
      setResults(importResults);

      const created = importResults.filter((r) => r.action === "created").length;
      const updated = importResults.filter((r) => r.action === "updated").length;
      if (importResults.length > 0) {
        toast.success(`Imported ${importResults.length} ${importResults.length === 1 ? "person" : "people"}: ${created} created, ${updated} updated.`);
        onSuccess?.();
      }
    } catch (err: any) {
      // The API answers a file with problems as one refusal listing every row (error.details.rows); show that list instead of a toast.
      const apiError = err?.response?.data?.error;
      const rows = apiError?.details?.rows;
      if (Array.isArray(rows) && rows.length > 0) {
        setRefusal({ message: apiError.message, rows });
      } else {
        toast.error(apiError?.message || err?.message || "Failed to process bulk upload.");
      }
    } finally {
      setIsUploading(false);
    }
  };

  const downloadTemplate = () => {
    setPendingAction({ type: 'download' });
    setIsConfirmOpen(true);
  };

  const executeDownload = async () => {
    const XLSX = await import("xlsx");

    // The import only refers to offices, departments and services that already exist, so the template carries the real ones: the person
    // filling it in copies names from the REFERENCE sheet, and the sample rows use a real office, department and service.
    let offices: Awaited<ReturnType<typeof catalogApi.listOffices>>;
    let departments: Awaited<ReturnType<typeof catalogApi.listDepartments>>;
    let services: Awaited<ReturnType<typeof catalogApi.listServices>>;
    try {
      [offices, departments, services] = await Promise.all([
        catalogApi.listOffices(),
        catalogApi.listDepartments(),
        catalogApi.listServices(),
      ]);
    } catch {
      toast.error("Could not load the offices, departments and services for the template. Try again.");
      return;
    }

    const reference: { "Office Name": string; "Department Name": string; "Service Name": string }[] = [];
    for (const office of offices) {
      const officeDepartments = departments.filter((d) => Number(d.office_id) === Number(office.id));
      if (officeDepartments.length === 0) {
        reference.push({ "Office Name": office.name, "Department Name": "", "Service Name": "" });
        continue;
      }
      for (const department of officeDepartments) {
        const departmentServices = services.filter(
          (s) => Number(s.office_id) === Number(office.id) && Number(s.department_id) === Number(department.id),
        );
        if (departmentServices.length === 0) {
          reference.push({ "Office Name": office.name, "Department Name": department.name, "Service Name": "" });
        }
        for (const service of departmentServices) {
          reference.push({ "Office Name": office.name, "Department Name": department.name, "Service Name": service.name });
        }
      }
    }
    const example = reference.find((r) => r["Department Name"] && r["Service Name"]) ?? reference.find((r) => r["Department Name"]) ?? reference[0];
    const exOffice = example?.["Office Name"] ?? "";
    const exDepartment = example?.["Department Name"] ?? "";
    const exService = example?.["Service Name"] ?? "";

    const sample = (name: string, key: string, roles: string, extra: Record<string, string> = {}) => ({
      "Full Name": name,
      "Email Address": `sample.${key}@example.invalid`,
      "Roles (comma separated)": roles,
      "Office Name": exOffice,
      "Department Name": "",
      "Services (comma separated)": "",
      "Company (Guests Only)": "",
      "ID Number (Guests Only)": "",
      ...extra,
    });
    const templateData = [
      sample("Sample Host", "host", "host", { "Department Name": exDepartment, "Services (comma separated)": exService }),
      sample("Sample Receptionist", "reception", "reception"),
      sample("Sample Administrator", "admin", "admin"),
      sample("Sample Host Receptionist", "both", "host,reception", { "Department Name": exDepartment }),
      sample("Sample Guest", "guest", "guest", { "Office Name": "", "Company (Guests Only)": "Sample Company", "ID Number (Guests Only)": "ID-0001" }),
    ];

    const instructions = [
      { "Section": "SAMPLE ROWS", "Details": "The five rows in 'User Data' are examples. Delete them (or replace them) before you upload, or they will be created as people." },
      { "Section": "ALL OR NOTHING", "Details": "If any row has a problem the whole file is refused and nothing is imported. The screen then lists every row to fix, so you correct them all and upload again." },
      { "Section": "ROLE LIST", "Details": "guest, host, reception, admin, super_host, super_reception, super_admin. A new person needs at least one." },
      { "Section": "MULTI-ROLE", "Details": "You can combine roles using commas (e.g., 'host,reception')" },
      { "Section": "OFFICE NAME", "Details": "Must match an existing, active office (see REFERENCE; capital letters and extra spaces do not matter, spelling does). An import never creates an office. Needed for admin, reception and host roles. An office administrator's blank office means their own office, and they can import only into it. A guest needs none." },
      { "Section": "DEPT NAME", "Details": "Needed for hosts. Must match a department of that office (see REFERENCE). Never created." },
      { "Section": "SERVICES", "Details": "Optional, hosts only. Comma-separated. Each must be a service of the host's department (see REFERENCE). Never created; they are added to what the host already offers." },
      { "Section": "PEOPLE WHO EXIST", "Details": "A person who already has an account is updated, not duplicated. Blank cells leave their name, office and roles as they are; a filled roles cell replaces their roles (and signs them out so the new roles apply). Deactivated or deleted accounts are refused: restore them under Users first." },
      { "Section": "PASSWORD", "Details": "Not set by import. Imported accounts get an unusable random password — the person signs in via SSO, or uses 'Forgot password' to set one from their email." },
    ];

    const wb = XLSX.utils.book_new();
    const wsData = XLSX.utils.json_to_sheet(templateData);
    wsData["!cols"] = [
      { wch: 25 }, { wch: 30 }, { wch: 20 }, { wch: 25 }, { wch: 12 }, { wch: 15 }, { wch: 15 }, { wch: 25 }, { wch: 20 },
    ];
    XLSX.utils.book_append_sheet(wb, wsData, "User Data");
    const wsInfo = XLSX.utils.json_to_sheet(instructions);
    wsInfo["!cols"] = [{ wch: 18 }, { wch: 110 }];
    XLSX.utils.book_append_sheet(wb, wsInfo, "GUIDELINES");
    const wsReference = XLSX.utils.json_to_sheet(reference.length ? reference : [{ "Office Name": "", "Department Name": "", "Service Name": "" }]);
    wsReference["!cols"] = [{ wch: 30 }, { wch: 30 }, { wch: 36 }];
    XLSX.utils.book_append_sheet(wb, wsReference, "REFERENCE");
    
    const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
    const blob = new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "GMS_Enterprise_Bulk_Provisioning.xlsx";
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <>
      <PasswordConfirmModal
        isOpen={isConfirmOpen}
        onClose={() => setIsConfirmOpen(false)}
        onConfirm={async () => {
          try {
            setIsConfirmOpen(false);
            if (pendingAction?.type === 'download') await executeDownload();
            if (pendingAction?.type === 'upload') await executeUpload();
          } catch (err) {
            console.error("[GMS] Action execution failed:", err);
          }
        }}
        title={pendingAction?.type === 'upload' ? "Confirm Bulk Import" : "Confirm Template Export"}
        description={
          pendingAction?.type === 'upload' 
            ? "You are about to import people from a file. Accounts are created or updated only if every row is valid; if any row has a problem nothing is imported."
            : "You are about to export a user provisioning template. Please confirm your identity."
        }
        actionLabel={pendingAction?.type === 'upload' ? "Start Import" : "Export Data"}
      />
      <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-surface-background/80 backdrop-blur-enterprise animate-in fade-in duration-200">
      <div className="relative w-full max-w-2xl rounded-3xl-enterprise border border-surface-border bg-surface-card p-8 shadow-2xl shadow-black/40">
        <button
          type="button"
          onClick={close}
          className="absolute right-6 top-6 rounded-full p-2 text-content-dimmed hover:bg-surface-overlay hover:text-content-base transition-colors"
        >
          <X className="h-5 w-5" />
        </button>

        <div className="flex items-start gap-4 mb-8">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl-enterprise bg-brand-primary/10 text-brand-accent">
            <Upload className="h-6 w-6" />
          </div>
          <div>
            <h2 className="text-2xl font-bold text-content-base">Bulk User Provisioning</h2>
            <p className="mt-1 text-content-muted text-sm">
              Upload an Excel or CSV file to provision multiple Hosts, Receptionists, Admins, or Guests at once.
            </p>
          </div>
        </div>

        {refusal ? (
          <div className="space-y-6">
            <div className="rounded-2xl-enterprise border border-rose-500/30 bg-rose-500/5 p-4 text-sm text-rose-100">
              <p className="font-bold">Nothing was imported.</p>
              <p className="mt-1 text-rose-200/80">
                {refusal.rows.length} {refusal.rows.length === 1 ? "problem" : "problems"} in your file. Correct them and upload it again; the import never creates an office, department or service, so names must match the REFERENCE sheet of the template.
              </p>
            </div>
            <div className="max-h-[320px] overflow-y-auto pr-2 ui-scrollbar space-y-2" data-testid="bulk-import-problems">
              {refusal.rows.map((r, idx) => (
                <div key={idx} className="rounded-2xl-enterprise border border-rose-500/20 bg-rose-500/5 p-3 text-sm">
                  <p className="font-semibold text-rose-100">
                    Row {r.row}
                    {r.email ? <span className="ml-2 font-normal text-rose-200/80">{r.email}</span> : null}
                  </p>
                  <p className="mt-1 text-rose-200/90">{r.message}</p>
                </div>
              ))}
            </div>
            <div className="flex gap-3 pt-2">
              <button type="button" onClick={close} className="ui-btn ui-btn-secondary flex-1 py-3.5">
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  setRefusal(null);
                  setFile(null);
                }}
                className="flex-1 rounded-2xl-enterprise bg-brand-primary py-4 font-bold text-white shadow-lg shadow-brand-primary/20 hover:bg-brand-primary/80 transition-all"
              >
                Choose a corrected file
              </button>
            </div>
          </div>
        ) : !results ? (
          <div className="space-y-6">
            <div
              onClick={() => fileInputRef.current?.click()}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              className={clsx(
                "group relative flex cursor-pointer flex-col items-center justify-center rounded-3xl-enterprise border-2 border-dashed p-12 transition-all",
                isDragging 
                  ? "border-brand-primary bg-brand-primary/10 scale-[0.98]"
                  : file 
                    ? "border-brand-primary/50 bg-brand-primary/5" 
                    : "border-surface-border bg-surface-background/40 hover:border-brand-primary/30 hover:bg-surface-background/60"
              )}
            >
              <input
                type="file"
                ref={fileInputRef}
                onChange={handleFileChange}
                accept=".xlsx,.xls,.csv"
                className="hidden"
              />
              
              <div className="flex h-16 w-16 items-center justify-center rounded-2xl-enterprise bg-surface-card text-content-dimmed group-hover:text-brand-accent transition-colors">
                {file ? <FileText className="h-8 w-8 text-brand-accent" /> : <Upload className="h-8 w-8" />}
              </div>
              
              <div className="mt-4 text-center">
                <p className="font-semibold text-content-base">
                  {file ? file.name : "Click to select or drag and drop"}
                </p>
                <p className="mt-1 text-xs text-content-dimmed">
                  Supported formats: .xlsx, .xls, .csv
                </p>
              </div>
            </div>

            <div className="flex items-center justify-between rounded-2xl-enterprise bg-surface-background/60 px-6 py-4">
              <div className="flex items-center gap-3 text-sm text-content-muted">
                <Download className="h-4 w-4 text-content-dimmed" />
                <span>Need a template with all roles?</span>
              </div>
              <button
                type="button"
                onClick={downloadTemplate}
                className="text-xs font-bold uppercase tracking-widest text-brand-accent hover:text-brand-primary transition-colors"
              >
                Download Template
              </button>
            </div>

            <div className="flex gap-3 pt-4">
              <button
                type="button"
                onClick={close}
                className="ui-btn ui-btn-secondary flex-1 py-3.5"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleUpload}
                disabled={!file || isUploading}
                className="flex-1 rounded-2xl-enterprise bg-brand-primary py-4 font-bold text-white shadow-lg shadow-brand-primary/20 hover:bg-brand-primary/80 disabled:opacity-50 transition-all flex items-center justify-center gap-2"
              >
                {isUploading ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : (
                  <Upload className="h-5 w-5" />
                )}
                Start Import
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            <div className="max-h-[350px] overflow-y-auto pr-2 ui-scrollbar space-y-3">
              {results.map((r, idx) => (
                <div 
                  key={idx} 
                  className={clsx(
                    "flex items-center justify-between gap-4 rounded-2xl-enterprise border p-4 text-sm",
                    r.success 
                      ? "border-emerald-500/20 bg-emerald-500/5 text-emerald-100" 
                      : "border-rose-500/20 bg-rose-500/5 text-rose-100"
                  )}
                >
                  <div className="flex items-center gap-3 truncate">
                    {r.success ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                    ) : (
                      <AlertCircle className="h-4 w-4 text-rose-400" />
                    )}
                    <div className="min-w-0">
                      <span className="block truncate font-medium">{r.email}</span>
                      {r.notes && r.notes.length > 0 && (
                        <span className="block truncate text-[11px] text-emerald-200/70">{r.notes.join(" ")}</span>
                      )}
                    </div>
                  </div>
                  {r.success && r.action && (
                    <span className="text-[10px] uppercase tracking-widest text-emerald-400 font-bold whitespace-nowrap">
                      {r.action === "updated" && r.changes && r.changes.length > 0 ? `updated: ${r.changes.join(", ")}` : r.action}
                    </span>
                  )}
                  {!r.success && (
                    <span className="text-[10px] uppercase tracking-widest text-rose-400 font-bold whitespace-nowrap">
                      {r.error || "Failed"}
                    </span>
                  )}
                </div>
              ))}
            </div>

            <div className="pt-4">
              <button
                type="button"
                onClick={close}
                className="flex-1 rounded-2xl-enterprise border border-surface-border bg-surface-background py-4 font-semibold text-content-base hover:bg-surface-overlay transition-colors w-full"
              >
                Done
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  </>
  );
}
