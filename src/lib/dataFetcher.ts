import { CDN_HOST } from '@/lib/utils';
import { Instrument } from '@/types/instrument';
import { Service } from '@/types/service';
import { mapServices } from '@/lib/serviceMapper';

export type DatasetType = 'instruments' | 'services';

const CACHE_TTL_MS = process.env.NEXT_PHASE === 'phase-production-build' ? 300_000 : 30_000;

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

let bundleCache: CacheEntry<InstrumentBundle> | null = null;
let bundleInflight: Promise<InstrumentBundle> | null = null;
let servicesCache: CacheEntry<Service[]> | null = null;
let servicesInflight: Promise<Service[]> | null = null;

/** Clears in-memory dataset caches (invoked on manual ISR revalidation). */
export function clearDataFetcherCache() {
  bundleCache = null;
  servicesCache = null;
}

async function fetchWithRetry(url: string, attempts = 3): Promise<Response> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url);
      if (res.ok || res.status < 500 || i === attempts - 1) {
        return res;
      }
    } catch (err) {
      lastError = err;
    }
    await new Promise(resolve => setTimeout(resolve, 400 * (i + 1)));
  }
  throw lastError;
}

export interface InstrumentBundle {
  main_data: Instrument[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  instituitiion_list: any[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  subsidized_list: any[];
}

export async function fetchInstrumentBundle(): Promise<InstrumentBundle> {
  if (bundleCache && Date.now() < bundleCache.expiresAt) {
    return bundleCache.value;
  }
  if (bundleInflight) {
    return bundleInflight;
  }

  bundleInflight = (async () => {
    try {
      const res = await fetchWithRetry(`${CDN_HOST}/instrument.json`);
      if (!res.ok) return { main_data: [], instituitiion_list: [], subsidized_list: [] };
      const data = await res.json();
      const bundle: InstrumentBundle = {
        main_data: data.main_data || [],
        instituitiion_list: data.instituitiion_list || data.institution_list || [],
        subsidized_list: data.subsidized || [],
      };
      if (bundle.main_data.length > 0) {
        bundleCache = { value: bundle, expiresAt: Date.now() + CACHE_TTL_MS };
      }
      return bundle;
    } catch (error) {
      console.error("Failed to fetch instrument bundle:", error);
      return bundleCache?.value || { main_data: [], instituitiion_list: [], subsidized_list: [] };
    } finally {
      bundleInflight = null;
    }
  })();

  return bundleInflight;
}

export async function fetchDataset(type: 'instruments'): Promise<Instrument[]>;
export async function fetchDataset(type: 'services'): Promise<Service[]>;
export async function fetchDataset(type: DatasetType): Promise<Instrument[] | Service[]>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function fetchDataset(type: DatasetType): Promise<any[]> {
  if (type === 'instruments') {
    const bundle = await fetchInstrumentBundle();
    return bundle.main_data;
  }

  if (servicesCache && Date.now() < servicesCache.expiresAt) {
    return servicesCache.value;
  }
  if (servicesInflight) {
    return servicesInflight;
  }

  servicesInflight = (async () => {
    try {
      const res = await fetchWithRetry(`${CDN_HOST}/services.json`);
      if (!res.ok) return [];
      const data = await res.json();
      const mapped = mapServices(data.main_services || []);
      if (mapped.length > 0) {
        servicesCache = { value: mapped, expiresAt: Date.now() + CACHE_TTL_MS };
      }
      return mapped;
    } catch (error) {
      console.error(`Failed to fetch dataset (${type}):`, error);
      return servicesCache?.value || [];
    } finally {
      servicesInflight = null;
    }
  })();

  return servicesInflight;
}

export async function fetchDistrictTaxonomy(): Promise<string[]> {
  try {
    // 1. Try services filters.json if available
    const svcRes = await fetchWithRetry(`${CDN_HOST}/api/services/filters.json`).catch(() => null);
    if (svcRes && svcRes.ok) {
      const data = await svcRes.json();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const districtCat = data.find((c: any) => c.id === 'district' || c.id === 'standardized_district');
      if (districtCat?.groups) {
        const districts = Object.values(districtCat.groups).flat() as string[];
        if (districts.length > 0) {
          return Array.from(new Set(districts)).filter(Boolean);
        }
      }
    }

    // 2. Fallback to instrument filters.json (maintained in sheets.yaml filterTaxonomy)
    const instRes = await fetchWithRetry(`${CDN_HOST}/api/instrument/filters.json`).catch(() => null);
    if (instRes && instRes.ok) {
      const data = await instRes.json();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const districtCat = data.find((c: any) => c.id === 'standardized_district' || c.id === 'district');
      if (districtCat?.groups) {
        const districts = Object.values(districtCat.groups).flat() as string[];
        if (districts.length > 0) {
          return Array.from(new Set(districts)).filter(Boolean);
        }
      }
    }
  } catch (error) {
    console.error("Failed to fetch district taxonomy from backend:", error);
  }

  // 3. Resilient fallback to 14 Kerala districts if offline
  return [
    'Thiruvananthapuram', 'Kollam', 'Pathanamthitta', 'Alappuzha',
    'Kottayam', 'Idukki', 'Ernakulam', 'Thrissur',
    'Palakkad', 'Malappuram', 'Kozhikode', 'Wayanad',
    'Kannur', 'Kasaragod'
  ];
}
