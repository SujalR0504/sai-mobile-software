import { useEffect, useMemo, useRef, useState } from "react";

interface Props {
  brand: {
    id: string;
    name: string;
    categoryId?: string;
    subcategoryId?: string;
  } | null;
  existingModels: any[];
  onImported: () => void;
}

interface CatalogueModel {
  id: string;
  path: string;
  title: string;
}

export function OnlineModelCatalogue({
  brand,
  existingModels,
  onImported,
}: Props) {
  const [catalogueBrand, setCatalogueBrand] = useState<any>(null);
  const [years, setYears] = useState<string[]>([]);
  const [year, setYear] = useState("");
  const [models, setModels] = useState<CatalogueModel[]>([]);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<any>(null);
  const [brandLoading, setBrandLoading] = useState(false);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const detailRequestId = useRef(0);

  useEffect(() => {
    let cancelled = false;

    async function loadBrand() {
      setCatalogueBrand(null);
      setYears([]);
      setYear("");
      setModels([]);
      setSelected(null);
      setBrandLoading(false);
      setModelsLoading(false);
      setDetailLoading(false);
      detailRequestId.current += 1;
      setError("");
      setMessage("");

      if (!brand) return;

      setBrandLoading(true);

      try {
        const response = await fetch("/api/tech-catalog/brands");
        const result = await response.json();

        if (!response.ok || !result.success) {
          throw new Error(result.error || "Unable to load catalogue brands.");
        }

        const normalize = (value: string) =>
          value.toLowerCase().replace(/[^a-z0-9]/g, "");

        // Explicit aliases for verified local-to-TechAPI brand differences.
        const brandAliases: Record<string, string> = {
          iphone: "apple",
        };

        const localBrandKey = normalize(brand.name);
        const techApiBrandSlug =
          brandAliases[localBrandKey] || normalize(brand.slug || brand.name);

        const match = result.brands.find((item: any) => {
          const slugMatch =
            normalize(item.slug || "") === techApiBrandSlug;

          const exactNameMatch =
            normalize(item.name || "") === localBrandKey;

          return slugMatch || exactNameMatch;
        });

        if (!match) {
          if (!cancelled) {
            setError(
              `Online catalogue does not currently contain ${brand.name}.`
            );
          }
          return;
        }

        if (cancelled) return;

        setCatalogueBrand(match);

        const yearResponse = await fetch(
          `/api/tech-catalog/brands/${match.slug}/years`
        );
        const yearResult = await yearResponse.json();

        if (!yearResponse.ok || !yearResult.success) {
          throw new Error(yearResult.error || "Unable to load model years.");
        }

        if (cancelled) return;

        const availableYears = yearResult.years.map(
          (item: any) => item.year
        );

        setYears(availableYears);

        if (availableYears.length) {
          setYear(availableYears[0]);
        }
      } catch (err: any) {
        if (!cancelled) setError(err.message || "Catalogue unavailable.");
      } finally {
        if (!cancelled) setBrandLoading(false);
      }
    }

    loadBrand();

    return () => {
      cancelled = true;
    };
  }, [brand?.id, brand?.name]);

  useEffect(() => {
    let cancelled = false;

    async function loadModels() {
      if (!catalogueBrand || !year) return;

      setModelsLoading(true);
      setModels([]);
      setSelected(null);
      setError("");

      try {
        const response = await fetch(
          `/api/tech-catalog/brands/${catalogueBrand.slug}/models?year=${encodeURIComponent(year)}`
        );
        const result = await response.json();

        if (!response.ok || !result.success) {
          throw new Error(result.error || "Unable to load models.");
        }

        if (!cancelled) setModels(result.models || []);
      } catch (err: any) {
        if (!cancelled) setError(err.message || "Unable to load models.");
      } finally {
        if (!cancelled) setModelsLoading(false);
      }
    }

    loadModels();

    return () => {
      cancelled = true;
      detailRequestId.current += 1;
    };
  }, [catalogueBrand, year]);

  const filteredModels = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return models;

    return models.filter((model) =>
      model.title.toLowerCase().includes(q)
    );
  }, [models, search]);

  async function viewModel(model: CatalogueModel) {
    if (!catalogueBrand || !year) return;

    const requestId = ++detailRequestId.current;

    setDetailLoading(true);
    setSelected(null);
    setError("");
    setMessage("");

    try {
      const params = new URLSearchParams({
        brand: catalogueBrand.slug,
        year,
        path: model.path,
      });

      const response = await fetch(
        `/api/tech-catalog/model?${params.toString()}`
      );
      const result = await response.json();

      if (!response.ok || !result.success) {
        throw new Error(result.error || "Unable to load specifications.");
      }

      if (requestId !== detailRequestId.current) return;

      setSelected({
        ...result.model,
        _cataloguePath: model.path,
      });
    } catch (err: any) {
      if (requestId === detailRequestId.current) {
        setError(err.message || "Unable to load model details.");
      }
    } finally {
      if (requestId === detailRequestId.current) {
        setDetailLoading(false);
      }
    }
  }

  async function importModel() {
    if (!brand || !selected) return;

    const rawName =
      selected.base_model_slug ||
      selected.name ||
      selected.slug;

    if (!rawName) {
      setError("Model name is missing from catalogue data.");
      return;
    }

    let modelName = String(rawName)
      .replace(/-/g, " ")
      .trim();

    const brandPrefix = brand.name.toLowerCase() + " ";
    if (modelName.toLowerCase().startsWith(brandPrefix)) {
      modelName = modelName.slice(brandPrefix.length);
    }

    modelName = modelName.replace(/\b\w/g, (c) => c.toUpperCase());

    const duplicate = existingModels.some(
      (item) =>
        item.name.trim().toLowerCase() === modelName.toLowerCase()
    );

    if (duplicate) {
      setError("This model already exists in your Local Models Master.");
      return;
    }

    setImporting(true);
    setError("");
    setMessage("");

    try {
      const releaseYear = selected.release_date
        ? Number(String(selected.release_date).slice(0, 4))
        : Number(year);

      const response = await fetch("/api/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          brandId: brand.id,
          categoryId: brand.categoryId || undefined,
          subcategoryId: brand.subcategoryId || undefined,
          name: modelName,
          modelNumber: undefined,
          releaseYear:
            Number.isFinite(releaseYear) && releaseYear > 1900
              ? releaseYear
              : undefined,
        }),
      });

      const result = await response.json();

      if (!response.ok) {
        throw new Error(result.error || "Model import failed.");
      }

      setMessage(`${modelName} imported into Local Models Master.`);
      onImported();
    } catch (err: any) {
      setError(err.message || "Unable to import model.");
    } finally {
      setImporting(false);
    }
  }

  if (!brand) {
    return (
      <div className="rounded-xl border border-border bg-card p-5 text-sm text-muted-foreground">
        Select a local company above to browse its online mobile catalogue.
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-border bg-card p-4 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-bold text-base">Online Model Catalogue</h3>
          <p className="text-xs text-muted-foreground mt-1">
            Browse external mobile models and import only the model you select.
          </p>
        </div>
        <span className="text-[10px] rounded-full bg-primary/10 text-primary px-2.5 py-1 font-semibold">
          TECHAPI
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-semibold mb-1.5">
            Company
          </label>
          <div className="rounded-lg border border-border px-3 py-2 text-sm">
            {brand.name}
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold mb-1.5">
            Release Year
          </label>
          <select
            value={year}
            onChange={(e) => setYear(e.target.value)}
            disabled={!years.length || brandLoading || modelsLoading}
            className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
          >
            {years.map((item) => (
              <option key={item} value={item}>
                {item === "unknown" ? "Unknown Year" : item}
              </option>
            ))}
          </select>
        </div>
      </div>

      <input
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Search online mobile models..."
        className="w-full rounded-lg border border-border bg-background px-3 py-2.5 text-sm"
      />

      {(brandLoading || modelsLoading) && (
        <div className="text-sm text-muted-foreground py-4">
          Loading online catalogue...
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-300 bg-rose-50 text-rose-700 p-3 text-sm">
          {error}
        </div>
      )}

      {message && (
        <div className="rounded-lg border border-emerald-300 bg-emerald-50 text-emerald-700 p-3 text-sm">
          {message}
        </div>
      )}

      {!brandLoading && !modelsLoading && models.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-80 overflow-y-auto">
          {filteredModels.map((model) => (
            <button
              key={model.path}
              type="button"
              onClick={() => viewModel(model)}
              className={`text-left rounded-lg border p-3 transition-colors ${
                selected?._cataloguePath === model.path
                  ? "border-primary bg-primary/5"
                  : "border-border hover:border-primary/50"
              }`}
            >
              <div className="text-sm font-semibold capitalize">
                {model.title}
              </div>
              <div className="text-[10px] text-muted-foreground mt-1">
                View specifications →
              </div>
            </button>
          ))}
        </div>
      )}

      {!brandLoading && !modelsLoading && models.length > 0 && filteredModels.length === 0 && (
        <div className="text-sm text-muted-foreground py-3">
          No matching models found.
        </div>
      )}

      {detailLoading && (
        <div className="text-sm text-muted-foreground">
          Loading specifications...
        </div>
      )}

      {selected && (
        <div className="rounded-xl border border-primary/30 p-4 space-y-3">
          <div className="flex flex-wrap justify-between gap-2">
            <div>
              <h4 className="font-bold">
                {selected.name || selected.base_model_slug}
              </h4>
              <p className="text-xs text-muted-foreground">
                {selected.release_date || "Release date unavailable"}
              </p>
            </div>
            <button
              type="button"
              disabled={importing}
              onClick={importModel}
              className="rounded-lg bg-primary text-primary-foreground px-4 py-2 text-xs font-bold disabled:opacity-50"
            >
              {importing ? "Importing..." : "Import Selected Model"}
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
            <div>
              <span className="text-muted-foreground">Processor</span>
              <p className="font-semibold mt-1">{selected.soc || "—"}</p>
            </div>
            <div>
              <span className="text-muted-foreground">RAM</span>
              <p className="font-semibold mt-1">
                {Array.isArray(selected.ram_gb)
                  ? selected.ram_gb.join(", ")
                  : selected.ram_gb ?? "—"}
              </p>
            </div>
            <div>
              <span className="text-muted-foreground">Storage</span>
              <p className="font-semibold mt-1">
                {Array.isArray(selected.storage_options_gb)
                  ? selected.storage_options_gb.join(", ")
                  : selected.storage_options_gb ?? "—"}
              </p>
            </div>
            <div>
              <span className="text-muted-foreground">Battery</span>
              <p className="font-semibold mt-1">
                {selected.battery_mah
                  ? `${selected.battery_mah} mAh`
                  : "—"}
              </p>
            </div>
            <div>
              <span className="text-muted-foreground">Display</span>
              <p className="font-semibold mt-1">
                {selected.display?.size_inches
                  ? `${selected.display.size_inches} inches`
                  : selected.display?.type || "—"}
              </p>
            </div>
            <div>
              <span className="text-muted-foreground">Weight</span>
              <p className="font-semibold mt-1">
                {selected.weight_g ? `${selected.weight_g} g` : "—"}
              </p>
            </div>
          </div>
        </div>
      )}

      <div className="border-t border-border pt-3 text-[10px] text-muted-foreground">
        Data from{" "}
        <a
          href="https://github.com/GetTechAPI/TechAPI"
          target="_blank"
          rel="noreferrer"
          className="underline"
        >
          TechAPI
        </a>
        {" "}· CC BY-SA 4.0. Imported data is subject to the same license.
        Device image licensing is separate and is not automatically imported.
      </div>
    </div>
  );
}
