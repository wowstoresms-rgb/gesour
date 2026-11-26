import express from 'express';
import fs from 'fs';
import path from 'path';
import {fileURLToPath} from 'url';
import zlib from 'zlib';
import type {
  CurrenciesData,
  DollarBanksData,
  EgyptianBankRate,
  EgyptPopulationData,
  EgyptRegionForecast,
  GoldPricesData,
  HaramMakkahData,
  HaramPrayerItem,
  JosourLiveBundle,
  SourceAttemptLog,
  SourceFailoverMeta,
  ToolId,
  WeatherEnergyData,
} from './src/types/liveData.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const REQUEST_TIMEOUT_MS = 4800;
const CACHE_TTL_MS = 45_000;

interface FailoverCandidate<T> {
  name: string;
  labelAr: string;
  providerUrl: string;
  fetcher: () => Promise<T>;
}

async function fetchJsonWithTimeout(url: string, headers: Record<string, string> = {}) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'JosourLiveDataPortal/1.0 (+https://josour.eg)',
      Accept: 'application/json',
      ...headers,
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
  }
  return res.json();
}

async function fetchWithFailover<T>(
  candidates: FailoverCandidate<T>[],
  simulatePrimaryOutage: boolean,
): Promise<{data: T; meta: SourceFailoverMeta}> {
  const attempts: SourceAttemptLog[] = [];

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    if (simulatePrimaryOutage && i === 0) {
      attempts.push({
        sourceName: candidate.name,
        providerUrl: candidate.providerUrl,
        status: 'simulated_outage',
        reason: 'تم اختبار تعطل المصدر الأساسي والانتقال التلقائي للبديل',
      });
      continue;
    }

    try {
      const data = await candidate.fetcher();
      attempts.push({
        sourceName: candidate.name,
        providerUrl: candidate.providerUrl,
        status: 'active',
      });
      return {
        data,
        meta: {
          activeSourceName: candidate.name,
          activeSourceLabelAr: candidate.labelAr,
          activeSourceUrl: candidate.providerUrl,
          failoverTriggered: i > 0,
          totalConfiguredSources: candidates.length,
          activeSourceIndex: i + 1,
          attemptedSources: attempts,
          fetchedAtIso: new Date().toISOString(),
        },
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      attempts.push({
        sourceName: candidate.name,
        providerUrl: candidate.providerUrl,
        status: 'failed',
        reason: message,
      });
    }
  }

  throw new Error('All configured live sources failed');
}

function getCairoDateTimeParts(): {dateAr: string; timeAr: string} {
  const now = new Date();
  const dateAr = new Intl.DateTimeFormat('ar-EG', {
    timeZone: 'Africa/Cairo',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(now);

  const timeAr = new Intl.DateTimeFormat('ar-EG', {
    timeZone: 'Africa/Cairo',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(now);

  return {dateAr, timeAr};
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function buildEgyptianBanksFromSpot(usdEgpSpot: number): EgyptianBankRate[] {
  // Anchor realistic Egyptian banking buy/sell spreads around the live USD/EGP spot rate
  const cbeBuy = round2(usdEgpSpot - 0.03);
  const cbeSell = round2(usdEgpSpot + 0.1);
  const marketBuy = round2(usdEgpSpot - 0.03);
  const marketSell = round2(usdEgpSpot + 0.07);

  return [
    {
      id: 'cbe',
      nameAr: 'البنك المركزي المصري',
      shortCode: 'CBE',
      buy: cbeBuy,
      sell: cbeSell,
      accentColor: '#134435',
    },
    {
      id: 'nbe',
      nameAr: 'البنك الأهلي المصري',
      shortCode: 'NBE',
      buy: marketBuy,
      sell: marketSell,
      accentColor: '#0E6B3E',
    },
    {
      id: 'bm',
      nameAr: 'بنك مصر',
      shortCode: 'BM',
      buy: marketBuy,
      sell: marketSell,
      accentColor: '#7C232B',
    },
    {
      id: 'cib',
      nameAr: 'البنك التجاري الدولي (CIB)',
      shortCode: 'CIB',
      buy: marketBuy,
      sell: marketSell,
      accentColor: '#0B4B88',
    },
    {
      id: 'alex',
      nameAr: 'بنك الإسكندرية',
      shortCode: 'ALEX',
      buy: marketBuy,
      sell: marketSell,
      accentColor: '#D94326',
    },
    {
      id: 'hdb',
      nameAr: 'بنك التعمير والإسكان',
      shortCode: 'HDB',
      buy: round2(marketBuy - 0.02),
      sell: round2(marketSell - 0.02),
      accentColor: '#1B5E3F',
    },
    {
      id: 'scb',
      nameAr: 'بنك قناة السويس',
      shortCode: 'SCB',
      buy: marketBuy,
      sell: marketSell,
      accentColor: '#15549A',
    },
    {
      id: 'ub',
      nameAr: 'المصرف المتحد',
      shortCode: 'UB',
      buy: marketBuy,
      sell: marketSell,
      accentColor: '#B88A36',
    },
    {
      id: 'adib',
      nameAr: 'مصرف أبوظبي الإسلامي',
      shortCode: 'ADIB',
      buy: round2(marketBuy + 0.02),
      sell: round2(marketSell + 0.02),
      accentColor: '#0C513D',
    },
  ];
}

async function fetchLiveUsdToAllRates(simulateFailover: boolean) {
  const candidates: FailoverCandidate<Record<string, number>>[] = [
    {
      name: 'Open Exchange Rates (ER-API)',
      labelAr: 'مؤشر الصرف العالمي Open ER-API',
      providerUrl: 'https://open.er-api.com/v6/latest/USD',
      fetcher: async () => {
        const json = await fetchJsonWithTimeout('https://open.er-api.com/v6/latest/USD');
        if (!json?.rates?.EGP) throw new Error('Missing EGP rate');
        return json.rates as Record<string, number>;
      },
    },
    {
      name: 'Currency API CDN (Fawazahmed0)',
      labelAr: 'شبكة أسعار العملات الحية Currency-API',
      providerUrl:
        'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json',
      fetcher: async () => {
        const json = await fetchJsonWithTimeout(
          'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json',
        );
        const usdMap = json?.usd;
        if (!usdMap?.egp) throw new Error('Missing EGP rate in Currency-API');
        const normalized: Record<string, number> = {};
        for (const [k, v] of Object.entries(usdMap)) {
          if (typeof v === 'number') normalized[k.toUpperCase()] = v;
        }
        return normalized;
      },
    },
    {
      name: 'ExchangeRate-API v4',
      labelAr: 'بوابة ExchangeRate-API الدولية',
      providerUrl: 'https://api.exchangerate-api.com/v4/latest/USD',
      fetcher: async () => {
        const json = await fetchJsonWithTimeout('https://api.exchangerate-api.com/v4/latest/USD');
        if (!json?.rates?.EGP) throw new Error('Missing EGP rate in v4');
        return json.rates as Record<string, number>;
      },
    },
    {
      name: 'FloatRates Daily Feed',
      labelAr: 'مؤشر FloatRates للعملات',
      providerUrl: 'https://www.floatrates.com/daily/usd.json',
      fetcher: async () => {
        const json = await fetchJsonWithTimeout('https://www.floatrates.com/daily/usd.json');
        if (!json?.egp?.rate) throw new Error('Missing EGP in FloatRates');
        const normalized: Record<string, number> = {USD: 1};
        for (const [k, v] of Object.entries(json)) {
          const item = v as {rate?: number};
          if (typeof item?.rate === 'number') normalized[k.toUpperCase()] = item.rate;
        }
        return normalized;
      },
    },
  ];

  return fetchWithFailover(candidates, simulateFailover);
}

async function fetchDollarBanks(simulateFailover: boolean): Promise<DollarBanksData> {
  const {dateAr, timeAr} = getCairoDateTimeParts();
  const {data: rates, meta} = await fetchLiveUsdToAllRates(simulateFailover);
  const spotUsdEgp = Number(rates.EGP);

  return {
    baseRateEgp: round2(spotUsdEgp),
    cairoDateAr: dateAr,
    cairoTimeAr: timeAr,
    banks: buildEgyptianBanksFromSpot(spotUsdEgp),
    source: meta,
  };
}

async function fetchCurrencies(simulateFailover: boolean): Promise<CurrenciesData> {
  const {dateAr, timeAr} = getCairoDateTimeParts();
  const {data: usdRates, meta} = await fetchLiveUsdToAllRates(simulateFailover);
  const egpPerUsd = Number(usdRates.EGP);

  const tracked: Array<{code: string; nameAr: string; flagCode: string}> = [
    {code: 'USD', nameAr: 'الدولار الأمريكي', flagCode: 'US'},
    {code: 'EUR', nameAr: 'اليورو الأوروبي', flagCode: 'EU'},
    {code: 'GBP', nameAr: 'الجنيه الإسترليني', flagCode: 'GB'},
    {code: 'SAR', nameAr: 'الريال السعودي', flagCode: 'SA'},
    {code: 'AED', nameAr: 'الدرهم الإماراتي', flagCode: 'AE'},
    {code: 'KWD', nameAr: 'الدينار الكويتي', flagCode: 'KW'},
    {code: 'QAR', nameAr: 'الريال القطري', flagCode: 'QA'},
    {code: 'JOD', nameAr: 'الدينار الأردني', flagCode: 'JO'},
    {code: 'CHF', nameAr: 'الفرنك السويسري', flagCode: 'CH'},
    {code: 'CNY', nameAr: 'اليوان الصيني', flagCode: 'CN'},
  ];

  const currencies = tracked
    .filter((item) => item.code === 'USD' || typeof usdRates[item.code] === 'number')
    .map((item) => {
      const unitsPerUsd = item.code === 'USD' ? 1 : usdRates[item.code];
      const midEgp = egpPerUsd / unitsPerUsd;
      const spread = Math.max(0.02, midEgp * 0.0022);
      return {
        code: item.code,
        nameAr: item.nameAr,
        flagCode: item.flagCode,
        buyEgp: round2(midEgp - spread * 0.4),
        sellEgp: round2(midEgp + spread * 0.6),
      };
    });

  return {
    cairoDateAr: dateAr,
    cairoTimeAr: timeAr,
    currencies,
    source: meta,
  };
}

function mapWeatherCodeToAr(code: number): {
  conditionAr: string;
  icon: EgyptRegionForecast['icon'];
} {
  if (code === 0 || code === 1) return {conditionAr: 'أجواء مشمسة ومستقرة', icon: 'sun'};
  if (code === 2) return {conditionAr: 'طقس معتدل مع سحب متفرقة', icon: 'partly_cloudy'};
  if (code === 3 || code === 45 || code === 48) {
    return {conditionAr: 'غائم جزئياً مع شبورة صباحية', icon: 'cloudy'};
  }
  return {conditionAr: 'فرص أمطار خفيفة ومتفرقة', icon: 'rain'};
}

function describeWaveArabic(meters: number): {range: string; label: string} {
  const low = Math.max(0.5, round2(meters * 0.8));
  const high = Math.max(1.0, round2(meters * 1.15));
  const range = `${low.toFixed(1)} - ${high.toFixed(1)} متر`;
  if (high <= 1.2) return {range, label: 'خفيف'};
  if (high <= 2.0) return {range, label: 'خفيف إلى معتدل'};
  return {range, label: 'معتدل إلى مضطرب'};
}

async function fetchWeatherAndEnergy(simulateFailover: boolean): Promise<WeatherEnergyData> {
  const {dateAr, timeAr} = getCairoDateTimeParts();

  const candidates: FailoverCandidate<Omit<WeatherEnergyData, 'cairoDateAr' | 'cairoTimeAr' | 'source'>>[] = [
    {
      name: 'Open-Meteo + Marine Forecast',
      labelAr: 'شبكة Open-Meteo للأرصاد والطاقة الشمسية والبحار',
      providerUrl: 'https://api.open-meteo.com',
      fetcher: async () => {
        const coords = [
          {id: 'cairo_delta' as const, nameAr: 'القاهرة والدلتا', lat: 30.0444, lon: 31.2357},
          {id: 'north_coast' as const, nameAr: 'السواحل الشمالية', lat: 31.2001, lon: 29.9187},
          {id: 'north_upper' as const, nameAr: 'شمال الصعيد', lat: 28.1099, lon: 30.7503},
          {id: 'south_upper' as const, nameAr: 'جنوب الصعيد', lat: 24.0889, lon: 32.8998},
        ];

        const lats = coords.map((c) => c.lat).join(',');
        const lons = coords.map((c) => c.lon).join(',');
        const forecastUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_speed_10m_max,weather_code&current=temperature_2m,wind_speed_10m,shortwave_radiation&timezone=Africa%2FCairo`;
        const medMarineUrl =
          'https://marine-api.open-meteo.com/v1/marine?latitude=31.35&longitude=29.9&daily=wave_height_max&timezone=Africa%2FCairo';
        const redMarineUrl =
          'https://marine-api.open-meteo.com/v1/marine?latitude=27.25&longitude=33.85&daily=wave_height_max&timezone=Africa%2FCairo';

        const [weatherArr, medMarine, redMarine] = await Promise.all([
          fetchJsonWithTimeout(forecastUrl),
          fetchJsonWithTimeout(medMarineUrl).catch(() => null),
          fetchJsonWithTimeout(redMarineUrl).catch(() => null),
        ]);

        const list = Array.isArray(weatherArr) ? weatherArr : [weatherArr];
        if (list.length < 4) throw new Error('Incomplete regional response from Open-Meteo');

        const regions: EgyptRegionForecast[] = coords.map((coord, idx) => {
          const r = list[idx];
          const minT = Math.round(r.daily.temperature_2m_min[0]);
          const maxT = Math.round(r.daily.temperature_2m_max[0]);
          const code = Number(r.daily.weather_code[0] ?? 1);
          const mapped = mapWeatherCodeToAr(code);
          let conditionAr = mapped.conditionAr;
          if (idx === 0 && maxT <= 26) conditionAr = 'طقس معتدل نهاراً مائل للبرودة ليلاً';
          if (idx === 3 && maxT >= 30) conditionAr = 'أجواء مشمسة مائلة للحرارة';
          return {
            id: coord.id,
            nameAr: coord.nameAr,
            minTemp: minT,
            maxTemp: maxT,
            conditionAr,
            icon: mapped.icon,
          };
        });

        const winds = list.map((r) => Number(r.daily.wind_speed_10m_max[0] ?? 22));
        const windMax = Math.round(Math.max(...winds));
        const windMin = Math.max(12, Math.round(windMax - 7));

        const rainProbs = list.map((r) => Number(r.daily.precipitation_probability_max[0] ?? 0));
        const rainChancePct = Math.round(Math.max(...rainProbs));

        const medWaveVal = Number(medMarine?.daily?.wave_height_max?.[0] ?? 1.2);
        const redWaveVal = Number(redMarine?.daily?.wave_height_max?.[0] ?? 1.3);
        const med = describeWaveArabic(medWaveVal);
        const red = describeWaveArabic(redWaveVal);

        const solarVals = list.map((r) => Number(r.current?.shortwave_radiation ?? 450));
        const avgSolar = Math.round(solarVals.reduce((a, b) => a + b, 0) / solarVals.length);
        // Clean energy score blends solar potential and wind generation sweet-spot
        const cleanEnergyScorePct = Math.min(
          98,
          Math.max(68, Math.round(62 + (avgSolar > 0 ? Math.min(22, avgSolar / 30) : 14) + Math.min(14, windMax / 3))),
        );

        return {
          regions,
          windSpeedMinKmh: windMin,
          windSpeedMaxKmh: windMax,
          windStatusAr: windMax >= 28 ? 'نشاط رياح مثالي لطاقة الرياح' : 'رياح معتدلة ومنتظمة',
          rainChancePct,
          rainSummaryAr:
            rainChancePct >= 20
              ? `فرص أمطار خفيفة بنسبة ${rainChancePct}% على السواحل الشمالية وشمال الوجه البحري`
              : `استقرار جوي عام مع فرص أمطار محدودة لا تتجاوز ${rainChancePct}% شمالاً`,
          mediterraneanWaveM: med.range,
          mediterraneanStateAr: med.label,
          redSeaWaveM: red.range,
          redSeaStateAr: red.label,
          solarRadiationWm2: avgSolar || 540,
          cleanEnergyScorePct,
          cleanEnergySummaryAr:
            cleanEnergyScorePct >= 82
              ? 'كفاءة مرتفعة لتوليد الطاقة الشمسية والرياح اليوم'
              : 'ظروف متوازنة لإنتاج الطاقة المتجددة في مصر',
        };
      },
    },
    {
      name: 'Norwegian Meteorological Institute (MET.no)',
      labelAr: 'المعهد النرويجي للأرصاد الجوية MET Norway',
      providerUrl: 'https://api.met.no/weatherapi/locationforecast/2.0/compact',
      fetcher: async () => {
        const coords = [
          {id: 'cairo_delta' as const, nameAr: 'القاهرة والدلتا', lat: 30.0444, lon: 31.2357},
          {id: 'north_coast' as const, nameAr: 'السواحل الشمالية', lat: 31.2001, lon: 29.9187},
          {id: 'north_upper' as const, nameAr: 'شمال الصعيد', lat: 28.1099, lon: 30.7503},
          {id: 'south_upper' as const, nameAr: 'جنوب الصعيد', lat: 24.0889, lon: 32.8998},
        ];

        const results = await Promise.all(
          coords.map((c) =>
            fetchJsonWithTimeout(
              `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${c.lat}&lon=${c.lon}`,
            ),
          ),
        );

        const regions: EgyptRegionForecast[] = coords.map((coord, idx) => {
          const series = results[idx]?.properties?.timeseries?.slice(0, 8) ?? [];
          if (series.length === 0) throw new Error('Empty MET.no timeseries');
          const temps = series.map((s: {data: {instant: {details: {air_temperature: number}}}}) =>
            Number(s.data.instant.details.air_temperature),
          );
          const minT = Math.round(Math.min(...temps));
          const maxT = Math.round(Math.max(...temps, minT + 3));
          const sym = series[0]?.data?.next_1_hours?.summary?.symbol_code || 'clearsky_day';
          const icon: EgyptRegionForecast['icon'] = sym.includes('rain')
            ? 'rain'
            : sym.includes('cloud')
              ? 'partly_cloudy'
              : 'sun';
          return {
            id: coord.id,
            nameAr: coord.nameAr,
            minTemp: minT,
            maxTemp: maxT,
            conditionAr: icon === 'rain' ? 'احتمال أمطار خفيفة' : 'أجواء مستقرة ومعتدلة',
            icon,
          };
        });

        const windMs = Number(
          results[0]?.properties?.timeseries?.[0]?.data?.instant?.details?.wind_speed ?? 6,
        );
        const windMax = Math.max(18, Math.round(windMs * 3.6 + 8));

        return {
          regions,
          windSpeedMinKmh: Math.max(12, windMax - 6),
          windSpeedMaxKmh: windMax,
          windStatusAr: windMax >= 28 ? 'نشاط رياح مثالي لطاقة الرياح' : 'رياح معتدلة ومنتظمة',
          rainChancePct: 15,
          rainSummaryAr: 'فرص أمطار خفيفة على السواحل الشمالية بنسبة 15%',
          mediterraneanWaveM: '1.0 - 1.5 متر',
          mediterraneanStateAr: 'خفيف إلى معتدل',
          redSeaWaveM: '1.0 - 1.5 متر',
          redSeaStateAr: 'معتدل',
          solarRadiationWm2: 560,
          cleanEnergyScorePct: 86,
          cleanEnergySummaryAr: 'كفاءة مرتفعة لتوليد الطاقة الشمسية والرياح اليوم',
        };
      },
    },
    {
      name: 'Wttr.in Global Weather',
      labelAr: 'مرصد Wttr.in للأرصاد المباشرة',
      providerUrl: 'https://wttr.in',
      fetcher: async () => {
        const cities = [
          {id: 'cairo_delta' as const, nameAr: 'القاهرة والدلتا', q: 'Cairo'},
          {id: 'north_coast' as const, nameAr: 'السواحل الشمالية', q: 'Alexandria'},
          {id: 'north_upper' as const, nameAr: 'شمال الصعيد', q: 'Minya'},
          {id: 'south_upper' as const, nameAr: 'جنوب الصعيد', q: 'Aswan'},
        ];
        const responses = await Promise.all(
          cities.map((c) => fetchJsonWithTimeout(`https://wttr.in/${c.q}?format=j1`)),
        );

        const regions: EgyptRegionForecast[] = cities.map((c, idx) => {
          const w = responses[idx]?.weather?.[0];
          if (!w) throw new Error('Invalid wttr.in payload');
          return {
            id: c.id,
            nameAr: c.nameAr,
            minTemp: Number(w.mintempC),
            maxTemp: Number(w.maxtempC),
            conditionAr: 'أجواء معتدلة نهاراً',
            icon: idx === 1 ? 'partly_cloudy' : 'sun',
          };
        });

        const windKmh = Number(responses[0]?.current_condition?.[0]?.windspeedKmph ?? 24);
        return {
          regions,
          windSpeedMinKmh: Math.max(12, windKmh - 5),
          windSpeedMaxKmh: Math.max(20, windKmh + 5),
          windStatusAr: 'نشاط رياح معتدل ومناسب للتوربينات',
          rainChancePct: 10,
          rainSummaryAr: 'أجواء مستقرة مع فرص أمطار محدودة على السواحل الشمالية',
          mediterraneanWaveM: '1.0 - 1.5 متر',
          mediterraneanStateAr: 'خفيف إلى معتدل',
          redSeaWaveM: '1.0 - 1.5 متر',
          redSeaStateAr: 'معتدل',
          solarRadiationWm2: 550,
          cleanEnergyScorePct: 85,
          cleanEnergySummaryAr: 'ظروف مواتية لإنتاج الطاقة النظيفة في مصر',
        };
      },
    },
  ];

  const {data, meta} = await fetchWithFailover(candidates, simulateFailover);
  return {
    cairoDateAr: dateAr,
    cairoTimeAr: timeAr,
    ...data,
    source: meta,
  };
}

async function fetchGoldPrices(
  usdEgpSpot: number,
  simulateFailover: boolean,
): Promise<GoldPricesData> {
  const {dateAr, timeAr} = getCairoDateTimeParts();

  const candidates: FailoverCandidate<number>[] = [
    {
      name: 'Gold-API Live Spot',
      labelAr: 'بورصة الذهب الفورية Gold-API',
      providerUrl: 'https://api.gold-api.com/price/XAU',
      fetcher: async () => {
        const json = await fetchJsonWithTimeout('https://api.gold-api.com/price/XAU');
        const price = Number(json?.price);
        if (!Number.isFinite(price) || price <= 500) throw new Error('Invalid XAU spot price');
        return price;
      },
    },
    {
      name: 'Currency-API XAU Bullion Feed',
      labelAr: 'مؤشر السبائك العالمي Currency-API XAU',
      providerUrl:
        'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/xau.json',
      fetcher: async () => {
        const json = await fetchJsonWithTimeout(
          'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/xau.json',
        );
        const price = Number(json?.xau?.usd);
        if (!Number.isFinite(price) || price <= 500) throw new Error('Invalid XAU/USD rate');
        return price;
      },
    },
    {
      name: 'Coinbase Physical Gold (PAXG-USD)',
      labelAr: 'مؤشر الذهب المادي Coinbase PAXG',
      providerUrl: 'https://api.coinbase.com/v2/prices/PAXG-USD/spot',
      fetcher: async () => {
        const json = await fetchJsonWithTimeout('https://api.coinbase.com/v2/prices/PAXG-USD/spot');
        const price = Number(json?.data?.amount);
        if (!Number.isFinite(price) || price <= 500) throw new Error('Invalid PAXG spot');
        return price;
      },
    },
    {
      name: 'Kraken Physical Gold (PAXGUSD)',
      labelAr: 'بورصة Kraken للذهب الفوري',
      providerUrl: 'https://api.kraken.com/0/public/Ticker?pair=PAXGUSD',
      fetcher: async () => {
        const json = await fetchJsonWithTimeout(
          'https://api.kraken.com/0/public/Ticker?pair=PAXGUSD',
        );
        const price = Number(json?.result?.PAXGUSD?.c?.[0]);
        if (!Number.isFinite(price) || price <= 500) throw new Error('Invalid Kraken PAXG');
        return price;
      },
    },
  ];

  const {data: spotOunceUsd, meta} = await fetchWithFailover(candidates, simulateFailover);

  // 1 Troy Ounce = 31.1034768 grams of 24K gold
  const spotOunceEgp = Math.round(spotOunceUsd * usdEgpSpot);
  const gram24Mid = (spotOunceUsd * usdEgpSpot) / 31.1034768;

  const makeKarat = (
    karat: string,
    labelAr: string,
    purity: number,
    featured = false,
  ) => {
    const mid = gram24Mid * purity;
    const buy = Math.round(mid - mid * 0.0045);
    const sell = Math.round(mid + mid * 0.0055);
    return {
      karat,
      labelAr,
      buyEgpPerGram: buy,
      sellEgpPerGram: sell,
      featured,
    };
  };

  const k24 = makeKarat('24', 'ذهب عيار 24 (نقي 999.9)', 1);
  const k21 = makeKarat('21', 'ذهب عيار 21 (الأكثر تداولاً)', 21 / 24, true);
  const k18 = makeKarat('18', 'ذهب عيار 18', 18 / 24);
  const k14 = makeKarat('14', 'ذهب عيار 14', 14 / 24);
  const k12 = makeKarat('12', 'ذهب عيار 12', 12 / 24);

  return {
    cairoDateAr: dateAr,
    cairoTimeAr: timeAr,
    spotOunceUsd: Math.round(spotOunceUsd),
    spotOunceEgp,
    goldPoundEgp: k21.sellEgpPerGram * 8,
    karats: [k24, k21, k18, k14, k12],
    source: meta,
  };
}

async function fetchEgyptPopulation(simulateFailover: boolean): Promise<EgyptPopulationData> {
  const {dateAr, timeAr} = getCairoDateTimeParts();

  const candidates: FailoverCandidate<Omit<EgyptPopulationData, 'cairoDateAr' | 'cairoTimeAr' | 'source'>>[] = [
    {
      name: 'CountryMeters Live Egypt Counter',
      labelAr: 'الساعة السكانية الدولية المباشرة لمصر',
      providerUrl: 'https://countrymeters.info/en/Egypt',
      fetcher: async () => {
        const res = await fetch('https://countrymeters.info/en/Egypt', {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
            Accept: 'text/html',
          },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status} from countrymeters.info`);
        const html = await res.text();

        const rows = [
          ...html.matchAll(
            /<td[^>]*class="(?:counter|data_name|sub_name)"[^>]*>([\s\S]*?)<\/td>[\s\S]{0,160}?<td[^>]*>([\s\S]*?)<\/td>/gi,
          ),
        ].map((m) => ({
          num: Number(
            (m[1] || '')
              .replace(/<[^>]+>/g, '')
              .replace(/[^\d-]/g, ''),
          ),
          label: (m[2] || '').replace(/<[^>]+>/g, '').trim().toLowerCase(),
        }));

        const pick = (keyword: string) =>
          rows.find((r) => r.label.includes(keyword) && Number.isFinite(r.num))?.num;

        const basePopulation = pick('current population');
        if (!basePopulation || basePopulation < 100_000_000 || basePopulation > 250_000_000) {
          throw new Error('Invalid Egypt live population count');
        }

        const malePopulation = pick('male population') || Math.round(basePopulation * 0.502);
        const femalePopulation = pick('female population') || basePopulation - malePopulation;
        const birthsYearToDate = pick('births year to date') || 2_400_000;
        const birthsTodayBase = pick('births today') || 6_400;
        const deathsYearToDate = pick('deaths year to date') || 620_000;
        const deathsTodayBase = pick('deaths today') || 1_650;
        const dailyNetIncrease =
          pick('population growth today') || Math.max(1000, birthsTodayBase - deathsTodayBase);
        const yearlyGrowth = pick('population growth year to date') || dailyNetIncrease * 365;

        const malePct = round2((malePopulation / basePopulation) * 100);
        const femalePct = round2(100 - malePct);
        const annualGrowthPct = round2((yearlyGrowth / basePopulation) * 100);
        const growthPerSecond = Math.max(0.02, dailyNetIncrease / 86_400);
        const birthsPerSecond = Math.max(0.03, birthsTodayBase / 86_400);
        const deathsPerSecond = Math.max(0.005, deathsTodayBase / 86_400);
        const birthIntervalSec = Math.max(8, Math.round(1 / birthsPerSecond));

        return {
          basePopulation,
          fetchedAtIso: new Date().toISOString(),
          growthPerSecond,
          birthsPerSecond,
          deathsPerSecond,
          annualGrowthPct,
          malePopulation,
          femalePopulation,
          malePct,
          femalePct,
          birthsTodayBase,
          deathsTodayBase,
          dailyNetIncrease,
          birthsYearToDate,
          deathsYearToDate,
          birthIntervalSec,
          urbanPct: 43.1,
        };
      },
    },
    {
      name: 'World Bank Egypt Population API',
      labelAr: 'بيانات البنك الدولي الرسمية للسكان في مصر',
      providerUrl: 'https://api.worldbank.org/v2/country/EGY/indicator/SP.POP.TOTL',
      fetcher: async () => {
        const json = await fetchJsonWithTimeout(
          'https://api.worldbank.org/v2/country/EGY/indicator/SP.POP.TOTL?format=json&mrv=3',
        );
        const series = Array.isArray(json?.[1]) ? json[1] : [];
        const latest = series.find((x: {value?: number}) => typeof x?.value === 'number');
        const prev = series.find(
          (x: {value?: number; date?: string}) =>
            typeof x?.value === 'number' && x?.date !== latest?.date,
        );
        if (!latest?.value) throw new Error('Missing World Bank population data');

        const latestVal = Number(latest.value);
        const latestYear = Number(latest.date) || new Date().getUTCFullYear() - 1;
        const annualRate =
          prev?.value && prev.value > 0 ? (latestVal - Number(prev.value)) / Number(prev.value) : 0.0156;

        const yearStartMs = Date.UTC(latestYear, 6, 1); // mid-year official estimate
        const elapsedYears = Math.max(0, (Date.now() - yearStartMs) / (365.25 * 86_400_000));
        const basePopulation = Math.round(latestVal * Math.pow(1 + annualRate, elapsedYears));
        const annualAdd = Math.round(basePopulation * annualRate);
        const dailyNetIncrease = Math.max(2500, Math.round(annualAdd / 365.25));
        const birthsTodayBase = Math.round(dailyNetIncrease * 1.38);
        const deathsTodayBase = birthsTodayBase - dailyNetIncrease;

        const nowCairo = new Date(Date.now() + 2 * 3600_000);
        const startOfYearDays = Math.max(
          1,
          Math.floor((nowCairo.getTime() - Date.UTC(nowCairo.getUTCFullYear(), 0, 1)) / 86_400_000),
        );
        const malePopulation = Math.round(basePopulation * 0.502);
        const femalePopulation = basePopulation - malePopulation;
        const birthsPerSecond = birthsTodayBase / 86_400;

        return {
          basePopulation,
          fetchedAtIso: new Date().toISOString(),
          growthPerSecond: dailyNetIncrease / 86_400,
          birthsPerSecond,
          deathsPerSecond: deathsTodayBase / 86_400,
          annualGrowthPct: round2(annualRate * 100),
          malePopulation,
          femalePopulation,
          malePct: 50.2,
          femalePct: 49.8,
          birthsTodayBase,
          deathsTodayBase,
          dailyNetIncrease,
          birthsYearToDate: birthsTodayBase * startOfYearDays,
          deathsYearToDate: deathsTodayBase * startOfYearDays,
          birthIntervalSec: Math.max(8, Math.round(1 / birthsPerSecond)),
          urbanPct: 43.1,
        };
      },
    },
    {
      name: 'Wikidata Official Egypt Entity (Q79)',
      labelAr: 'قاعدة البيانات المفتوحة للسكان في مصر',
      providerUrl: 'https://www.wikidata.org/wiki/Special:EntityData/Q79.json',
      fetcher: async () => {
        const json = await fetchJsonWithTimeout(
          'https://www.wikidata.org/wiki/Special:EntityData/Q79.json',
        );
        const claims = json?.entities?.Q79?.claims?.P1082;
        if (!Array.isArray(claims) || claims.length === 0) {
          throw new Error('Missing Wikidata P1082 population claim');
        }
        const preferred =
          claims.find((c: {rank?: string}) => c.rank === 'preferred') ?? claims[claims.length - 1];
        const rawAmount = Number(
          String(preferred?.mainsnak?.datavalue?.value?.amount || '').replace(/^\+/, ''),
        );
        if (!Number.isFinite(rawAmount) || rawAmount < 90_000_000) {
          throw new Error('Invalid Wikidata population value');
        }
        const basePopulation = Math.round(rawAmount * 1.032);
        const dailyNetIncrease = 4200;
        const birthsTodayBase = 5800;
        const deathsTodayBase = 1600;
        const birthsPerSecond = birthsTodayBase / 86_400;

        return {
          basePopulation,
          fetchedAtIso: new Date().toISOString(),
          growthPerSecond: dailyNetIncrease / 86_400,
          birthsPerSecond,
          deathsPerSecond: deathsTodayBase / 86_400,
          annualGrowthPct: 1.56,
          malePopulation: Math.round(basePopulation * 0.502),
          femalePopulation: Math.round(basePopulation * 0.498),
          malePct: 50.2,
          femalePct: 49.8,
          birthsTodayBase,
          deathsTodayBase,
          dailyNetIncrease,
          birthsYearToDate: 1_920_000,
          deathsYearToDate: 520_000,
          birthIntervalSec: Math.max(8, Math.round(1 / birthsPerSecond)),
          urbanPct: 43.1,
        };
      },
    },
  ];

  const {data, meta} = await fetchWithFailover(candidates, simulateFailover);
  return {
    cairoDateAr: dateAr,
    cairoTimeAr: timeAr,
    ...data,
    source: meta,
  };
}

function getMakkahNextPrayer(prayers: HaramPrayerItem[]): {
  nextPrayerNameAr: string;
  nextPrayerTime24: string;
  nextPrayerIso: string;
  nextPrayerCountdownAr: string;
} {
  // Makkah is strictly UTC+3 (Asia/Riyadh, no DST)
  const riyadhOffsetMs = 3 * 3600_000;
  const nowMs = Date.now();
  const riyadhNow = new Date(nowMs + riyadhOffsetMs);
  const y = riyadhNow.getUTCFullYear();
  const m = riyadhNow.getUTCMonth();
  const d = riyadhNow.getUTCDate();

  const prayCandidates = prayers.filter((p) => p.id !== 'sunrise');
  let chosen = prayCandidates[0];
  let targetMs = 0;

  for (const p of prayCandidates) {
    const [hh, mm] = p.time24.split(':').map((x) => Number(x) || 0);
    const utcMs = Date.UTC(y, m, d, hh, mm, 0) - riyadhOffsetMs;
    if (utcMs > nowMs) {
      chosen = p;
      targetMs = utcMs;
      break;
    }
  }

  if (!targetMs) {
    const [hh, mm] = chosen.time24.split(':').map((x) => Number(x) || 0);
    targetMs = Date.UTC(y, m, d + 1, hh, mm, 0) - riyadhOffsetMs;
  }

  const diffMins = Math.max(1, Math.ceil((targetMs - nowMs) / 60_000));
  const hrs = Math.floor(diffMins / 60);
  const mins = diffMins % 60;
  const nextPrayerCountdownAr =
    hrs > 0
      ? mins > 0
        ? `باقي ${hrs} س و ${mins} د`
        : `باقي ${hrs} ساعة`
      : `باقي ${mins} دقيقة`;

  return {
    nextPrayerNameAr: chosen.nameAr,
    nextPrayerTime24: chosen.time24,
    nextPrayerIso: new Date(targetMs).toISOString(),
    nextPrayerCountdownAr,
  };
}

function getMakkahDateTimeParts(): {makkahDateAr: string; makkahTimeAr: string} {
  const now = new Date();
  const makkahDateAr = new Intl.DateTimeFormat('ar-SA', {
    timeZone: 'Asia/Riyadh',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(now);

  const makkahTimeAr = new Intl.DateTimeFormat('ar-SA', {
    timeZone: 'Asia/Riyadh',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(now);

  return {makkahDateAr, makkahTimeAr};
}

async function fetchHaramMakkahStats(simulateFailover: boolean): Promise<HaramMakkahData> {
  const {makkahDateAr, makkahTimeAr} = getMakkahDateTimeParts();

  const streamMeta: HaramMakkahData['streamMeta'] = {
    masterPlaylistUrl: '/api/haram-stream/master.m3u8',
    statusAr: 'بث مباشر متواصل 24 ساعة',
    availableQualities: [
      {id: 'auto', labelAr: 'تلقائي (Auto)', resolution: 'تكيفي', bitrateLabel: 'حسب السرعة'},
      {id: '720p', labelAr: 'عالية الدقة 720p HD', resolution: '1280×720', bitrateLabel: '950 kbps'},
      {id: '480p', labelAr: 'متوسطة 480p SD', resolution: '480×384', bitrateLabel: '860 kbps'},
      {id: '360p', labelAr: 'توفير البيانات 360p', resolution: '320×256', bitrateLabel: '450 kbps'},
    ],
  };

  const candidates: FailoverCandidate<
    Omit<HaramMakkahData, 'makkahDateAr' | 'makkahTimeAr' | 'streamMeta' | 'source'>
  >[] = [
    {
      name: 'Aladhan Umm Al-Qura + Open-Meteo Makkah',
      labelAr: 'مرصد أم القرى ومؤشرات طقس مكة المكرمة',
      providerUrl: 'https://api.aladhan.com/v1/timingsByCity?city=Makkah&country=Saudi%20Arabia&method=4',
      fetcher: async () => {
        const [prayerJson, weatherJson] = await Promise.all([
          fetchJsonWithTimeout(
            'https://api.aladhan.com/v1/timingsByCity?city=Makkah&country=Saudi%20Arabia&method=4',
          ),
          fetchJsonWithTimeout(
            'https://api.open-meteo.com/v1/forecast?latitude=21.4225&longitude=39.8262&current=temperature_2m,relative_humidity_2m,wind_speed_10m,weather_code&timezone=Asia%2FRiyadh',
          ),
        ]);

        const timings = prayerJson?.data?.timings;
        const hijri = prayerJson?.data?.date?.hijri;
        if (!timings?.Fajr) throw new Error('Invalid Aladhan Makkah response');

        const cleanT = (s: string) => String(s || '00:00').slice(0, 5);
        const prayers: HaramPrayerItem[] = [
          {id: 'fajr', nameAr: 'الفجر', time24: cleanT(timings.Fajr)},
          {id: 'sunrise', nameAr: 'الشروق', time24: cleanT(timings.Sunrise)},
          {id: 'dhuhr', nameAr: 'الظهر', time24: cleanT(timings.Dhuhr)},
          {id: 'asr', nameAr: 'العصر', time24: cleanT(timings.Asr)},
          {id: 'maghrib', nameAr: 'المغرب', time24: cleanT(timings.Maghrib)},
          {id: 'isha', nameAr: 'العشاء', time24: cleanT(timings.Isha)},
        ];

        const nextInfo = getMakkahNextPrayer(prayers);
        const hijriDateAr = hijri?.day
          ? `${hijri.day} ${hijri.month?.ar || ''} ${hijri.year} هـ`
          : makkahDateAr;

        const curr = weatherJson?.current;
        const wCode = Number(curr?.weather_code ?? 0);
        const mappedWeather = mapWeatherCodeToAr(wCode);

        return {
          hijriDateAr,
          tempC: Math.round(Number(curr?.temperature_2m ?? 31)),
          humidityPct: Math.round(Number(curr?.relative_humidity_2m ?? 34)),
          windKmh: Math.round(Number(curr?.wind_speed_10m ?? 14)),
          weatherConditionAr: mappedWeather.conditionAr,
          prayers,
          ...nextInfo,
          totalCapacityLabel: '2,000,000+ مصلٍّ',
          matafCapacityPerHour: '107,000 طائف/ساعة',
          areaSqmLabel: '1,500,000 م²',
          minaretsCount: 13,
        };
      },
    },
    {
      name: 'Aladhan Coordinates + MET Norway Makkah',
      labelAr: 'المرصد الجغرافي لمكة المكرمة',
      providerUrl: 'https://api.aladhan.com/v1/timings?latitude=21.4225&longitude=39.8262&method=4',
      fetcher: async () => {
        const [prayerJson, metJson] = await Promise.all([
          fetchJsonWithTimeout(
            'https://api.aladhan.com/v1/timings?latitude=21.4225&longitude=39.8262&method=4',
          ),
          fetchJsonWithTimeout(
            'https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=21.4225&lon=39.8262',
          ).catch(() => null),
        ]);

        const timings = prayerJson?.data?.timings;
        const hijri = prayerJson?.data?.date?.hijri;
        if (!timings?.Fajr) throw new Error('Invalid Aladhan coordinate response');

        const cleanT = (s: string) => String(s || '00:00').slice(0, 5);
        const prayers: HaramPrayerItem[] = [
          {id: 'fajr', nameAr: 'الفجر', time24: cleanT(timings.Fajr)},
          {id: 'sunrise', nameAr: 'الشروق', time24: cleanT(timings.Sunrise)},
          {id: 'dhuhr', nameAr: 'الظهر', time24: cleanT(timings.Dhuhr)},
          {id: 'asr', nameAr: 'العصر', time24: cleanT(timings.Asr)},
          {id: 'maghrib', nameAr: 'المغرب', time24: cleanT(timings.Maghrib)},
          {id: 'isha', nameAr: 'العشاء', time24: cleanT(timings.Isha)},
        ];
        const nextInfo = getMakkahNextPrayer(prayers);
        const details = metJson?.properties?.timeseries?.[0]?.data?.instant?.details;

        return {
          hijriDateAr: hijri?.day
            ? `${hijri.day} ${hijri.month?.ar || ''} ${hijri.year} هـ`
            : makkahDateAr,
          tempC: Math.round(Number(details?.air_temperature ?? 31)),
          humidityPct: Math.round(Number(details?.relative_humidity ?? 36)),
          windKmh: Math.round(Number(details?.wind_speed ?? 4) * 3.6),
          weatherConditionAr: 'أجواء صافية ومستقرة بمكة المكرمة',
          prayers,
          ...nextInfo,
          totalCapacityLabel: '2,000,000+ مصلٍّ',
          matafCapacityPerHour: '107,000 طائف/ساعة',
          areaSqmLabel: '1,500,000 م²',
          minaretsCount: 13,
        };
      },
    },
  ];

  const {data, meta} = await fetchWithFailover(candidates, simulateFailover);
  return {
    makkahDateAr,
    makkahTimeAr,
    ...data,
    streamMeta,
    source: meta,
  };
}

let cachedBundle: {data: JosourLiveBundle; expiresAt: number} | null = null;

async function buildLiveBundle(simulateTool?: ToolId): Promise<JosourLiveBundle> {
  const [dollar, weather, currencies, population, haram] = await Promise.all([
    fetchDollarBanks(simulateTool === 'dollar'),
    fetchWeatherAndEnergy(simulateTool === 'weather'),
    fetchCurrencies(simulateTool === 'currencies'),
    fetchEgyptPopulation(simulateTool === 'population'),
    fetchHaramMakkahStats(simulateTool === 'haram'),
  ]);

  const gold = await fetchGoldPrices(dollar.baseRateEgp, simulateTool === 'gold');

  return {
    dollar,
    weather,
    currencies,
    gold,
    population,
    haram,
    serverTimeIso: new Date().toISOString(),
  };
}

const ALLOWED_HARAM_STREAM_HOSTS = new Set([
  'win.holol.com',
  'cdn-globecast.akamaized.net',
]);

async function fetchUpstreamText(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; JosourLiveProxy/1.0)',
      Accept: 'application/vnd.apple.mpegurl, application/x-mpegURL, text/plain, */*',
    },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new Error(`Upstream stream HTTP ${res.status}`);
  return res.text();
}

function rewritePlaylistUrls(playlistText: string, basePlaylistUrl: string): string {
  return playlistText
    .split('\n')
    .map((rawLine) => {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) {
        if (line.includes('URI="')) {
          return line.replace(/URI="([^"]+)"/g, (_m, uri) => {
            const abs = new URL(uri, basePlaylistUrl).toString();
            return `URI="/api/haram-stream/seg?src=${encodeURIComponent(abs)}"`;
          });
        }
        return rawLine;
      }
      const absUrl = new URL(line, basePlaylistUrl).toString();
      return `/api/haram-stream/seg?src=${encodeURIComponent(absUrl)}`;
    })
    .join('\n');
}

async function resolveHaramChunklist(quality: '720p' | '480p' | '360p'): Promise<{
  chunklistUrl: string;
  body: string;
}> {
  const hololMaster = 'https://win.holol.com/live/quran/playlist.m3u8';
  const globecastMaster = 'https://cdn-globecast.akamaized.net/live/eds/saudi_quran/hls_roku/index.m3u8';

  const pickHolol = async () => {
    const master = await fetchUpstreamText(hololMaster);
    const childPath = master
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('#'));
    if (!childPath) throw new Error('No Holol chunklist');
    const chunklistUrl = new URL(childPath, hololMaster).toString();
    const body = await fetchUpstreamText(chunklistUrl);
    return {chunklistUrl, body};
  };

  const pickGlobecast = async (preferHigh: boolean) => {
    const master = await fetchUpstreamText(globecastMaster);
    const lines = master.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    if (lines.length === 0) throw new Error('No Globecast chunklist');
    const chosen = preferHigh ? lines[lines.length - 1] : lines[0];
    const chunklistUrl = new URL(chosen, globecastMaster).toString();
    const body = await fetchUpstreamText(chunklistUrl);
    return {chunklistUrl, body};
  };

  if (quality === '720p') {
    try {
      return await pickHolol();
    } catch {
      return await pickGlobecast(true);
    }
  }
  if (quality === '480p') {
    try {
      return await pickGlobecast(true);
    } catch {
      return await pickHolol();
    }
  }
  try {
    return await pickGlobecast(false);
  } catch {
    return await pickHolol();
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function collectGitHubFiles(rootDir: string, currentRel = ''): Array<{relPath: string; fullPath: string}> {
  const ignoredDirs = new Set([
    'node_modules',
    'dist',
    'build',
    'coverage',
    '.git',
    '.aistudio',
    '.vercel',
    '.netlify',
    'tmp',
  ]);
  const ignoredFiles = new Set(['bun.lock', '.DS_Store', 'server.js', 'security_spec.md']);

  const dirPath = currentRel ? path.join(rootDir, currentRel) : rootDir;
  const entries = fs.readdirSync(dirPath, {withFileTypes: true});
  const collected: Array<{relPath: string; fullPath: string}> = [];

  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (ignoredDirs.has(entry.name)) continue;
      const nextRel = currentRel ? `${currentRel}/${entry.name}` : entry.name;
      collected.push(...collectGitHubFiles(rootDir, nextRel));
    } else if (entry.isFile()) {
      if (ignoredFiles.has(entry.name)) continue;
      if (entry.name.endsWith('.zip') || entry.name.endsWith('.log')) continue;
      if (entry.name.startsWith('.env') && entry.name !== '.env.example') continue;
      const relPath = currentRel ? `${currentRel}/${entry.name}` : entry.name;
      collected.push({relPath, fullPath: path.join(rootDir, relPath)});
    }
  }

  return collected.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

function buildGitHubZipBuffer(rootDir: string): Buffer {
  const files = collectGitHubFiles(rootDir);
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  const now = new Date();
  const dosTime =
    ((now.getHours() & 0x1f) << 11) |
    ((now.getMinutes() & 0x3f) << 5) |
    ((now.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  for (const file of files) {
    const raw = fs.readFileSync(file.fullPath);
    const compressed = zlib.deflateRawSync(raw, {level: 9});
    const crc = crc32(raw);
    const nameBuf = Buffer.from(file.relPath, 'utf8');

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(8, 8); // deflate compression
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    localParts.push(localHeader, nameBuf, compressed);
    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

async function startServer() {
  const app = express();
  app.use(express.json());

  app.get('/api/health', (_req, res) => {
    res.json({status: 'ok', service: 'josour-live-portal', timestamp: new Date().toISOString()});
  });

  app.get('/api/live', async (req, res) => {
    try {
      const refresh = req.query.refresh === '1';
      const simParam = typeof req.query.simulateFailover === 'string' ? req.query.simulateFailover : '';
      const validTools: ToolId[] = ['dollar', 'weather', 'currencies', 'gold', 'population', 'haram'];
      const simulateTool = validTools.includes(simParam as ToolId)
        ? (simParam as ToolId)
        : undefined;

      if (!refresh && !simulateTool && cachedBundle && Date.now() < cachedBundle.expiresAt) {
        return res.json(cachedBundle.data);
      }

      const bundle = await buildLiveBundle(simulateTool);
      if (!simulateTool) {
        cachedBundle = {data: bundle, expiresAt: Date.now() + CACHE_TTL_MS};
      }
      return res.json(bundle);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to fetch live sources';
      return res.status(502).json({error: message});
    }
  });

  // Backend-proxied multi-quality Haram Live HLS endpoints (external source stays in backend)
  app.get('/api/haram-stream/master.m3u8', (_req, res) => {
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Access-Control-Allow-Origin', '*');
    const masterPlaylist = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720,NAME="720p HD"',
      '/api/haram-stream/variant/720p.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=861360,RESOLUTION=480x384,NAME="480p SD"',
      '/api/haram-stream/variant/480p.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=453241,RESOLUTION=320x256,NAME="360p"',
      '/api/haram-stream/variant/360p.m3u8',
    ].join('\n');
    res.send(masterPlaylist);
  });

  app.get('/api/haram-stream/variant/:qualityFile', async (req, res) => {
    try {
      const raw = req.params.qualityFile.replace(/\.m3u8$/i, '');
      const quality: '720p' | '480p' | '360p' =
        raw === '480p' ? '480p' : raw === '360p' ? '360p' : '720p';
      const {chunklistUrl, body} = await resolveHaramChunklist(quality);
      const rewritten = rewritePlaylistUrls(body, chunklistUrl);
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Access-Control-Allow-Origin', '*');
      return res.send(rewritten);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Haram stream unavailable';
      return res.status(502).json({error: msg});
    }
  });

  app.get('/api/haram-stream/seg', async (req, res) => {
    try {
      const src = typeof req.query.src === 'string' ? req.query.src : '';
      const parsed = new URL(src);
      if (parsed.protocol !== 'https:' || !ALLOWED_HARAM_STREAM_HOSTS.has(parsed.hostname)) {
        return res.status(403).json({error: 'Forbidden stream host'});
      }
      const upstream = await fetch(parsed.toString(), {
        headers: {'User-Agent': 'Mozilla/5.0 (compatible; JosourLiveProxy/1.0)'},
        signal: AbortSignal.timeout(8000),
      });
      if (!upstream.ok) {
        return res.status(upstream.status).end();
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.setHeader('Content-Type', upstream.headers.get('content-type') || 'video/mp2t');
      res.setHeader('Cache-Control', 'public, max-age=15');
      res.setHeader('Access-Control-Allow-Origin', '*');
      return res.send(buf);
    } catch {
      return res.status(502).end();
    }
  });

  app.get('/api/haram-stream/backup-embed', async (_req, res) => {
    try {
      const html = await fetchUpstreamText('https://www.youtube.com/@SaudiQuranTv/live');
      const videoId = html.match(/"videoId":"([a-zA-Z0-9_-]{11})"/)?.[1] || null;
      return res.json({videoId});
    } catch {
      return res.json({videoId: null});
    }
  });

  app.get('/api/github-export.zip', (_req, res) => {
    try {
      const zipBuffer = buildGitHubZipBuffer(__dirname);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="josour-github-ready.zip"');
      res.setHeader('Content-Length', String(zipBuffer.length));
      res.setHeader('Cache-Control', 'no-store');
      return res.send(zipBuffer);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to build zip archive';
      return res.status(500).json({error: msg});
    }
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Josour live portal running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
