/* 省-市-区地区检索
 * 数据来自本地 regions.json（china-division，MIT），不联网。
 * 规则：国家级原文在任何地区筛选下都保留；省级/市级原文在更细一级筛选时也保留，
 *      区县级原文只在对应区县出现。
 */

const REGION_URL = new URL('../data/regions.json', import.meta.url);
const MUNICIPALITIES = new Set(['北京市', '天津市', '上海市', '重庆市']);
let regionPromise = null;

export function isRegionActive(selection) {
  return Boolean(selection && (selection.province || selection.city || selection.district));
}

function normalizeLabel(value) {
  return String(value || '').replace(/\s+/g, '').replace(/[·・]/g, '');
}

function addAliases(map, item, aliases) {
  for (const alias of aliases) {
    if (!alias) continue;
    if (!map.has(alias) || map.get(alias).length < item.name.length) map.set(alias, item);
  }
}

function buildIndex(data) {
  const provinces = data.provinces || [];
  const provinceByCode = new Map();
  const cityByCode = new Map();
  const districtByCode = new Map();
  const provinceAliases = new Map();

  for (const province of provinces) {
    provinceByCode.set(province.code, province);
    addAliases(provinceAliases, province, [province.name, province.short]);
    const cities = [];
    for (const city of province.cities || []) {
      const cityEntry = { ...city, provinceCode: province.code, provinceName: province.name };
      cityByCode.set(city.code, cityEntry);
      cities.push(cityEntry);
      const districts = [];
      for (const district of city.districts || []) {
        const districtEntry = {
          ...district,
          provinceCode: province.code,
          provinceName: province.name,
          cityCode: city.code,
          cityName: city.name,
        };
        districtByCode.set(district.code, districtEntry);
        districts.push(districtEntry);
      }
      cityEntry.districts = districts;
    }
    province.cities = cities;
  }

  return {
    source: data.source || '',
    updatedAt: data.updatedAt || '',
    provinces,
    provinceByCode,
    cityByCode,
    districtByCode,
    provinceAliases,
  };
}

export async function loadRegions() {
  if (!regionPromise) {
    regionPromise = fetch(REGION_URL, { cache: 'force-cache' })
      .then((response) => {
        if (!response.ok) throw new Error(`行政区划数据 HTTP ${response.status}`);
        return response.json();
      })
      .then(buildIndex)
      .catch((error) => {
        regionPromise = null;
        throw error;
      });
  }
  return regionPromise;
}

export function citiesFor(index, provinceCode) {
  return index?.provinceByCode.get(provinceCode)?.cities || [];
}

export function districtsFor(index, provinceCode, cityCode) {
  const city = index?.cityByCode.get(cityCode);
  if (!city || city.provinceCode !== provinceCode) return [];
  return city.districts || [];
}

function matchProvince(index, label) {
  let best = null;
  for (const [alias, province] of index.provinceAliases) {
    if (label === alias || label.startsWith(alias)) {
      if (!best || alias.length > best.alias.length) best = { alias, province };
    }
  }
  return best;
}

function matchCity(province, label) {
  let best = null;
  for (const city of province.cities || []) {
    for (const alias of [city.name, city.short]) {
      if (!alias) continue;
      if (label === alias || label.startsWith(alias)) {
        if (!best || alias.length > best.alias.length) best = { alias, city };
      }
    }
  }
  return best;
}

function matchDistrict(city, label) {
  let best = null;
  for (const district of city.districts || []) {
    if (label === district.name || label.startsWith(district.name)) {
      if (!best || district.name.length > best.name.length) best = { name: district.name, district };
    }
  }
  return best;
}

function matchMunicipalityDistrict(province, label) {
  for (const city of province.cities || []) {
    const found = matchDistrict(city, label);
    if (found) return { city, district: found.district };
  }
  return null;
}

export function parseRegionLabel(index, labelValue) {
  const label = normalizeLabel(labelValue);
  if (!index || !label) return { unknown: true, label: '未标注' };
  if (label.includes('全国') || label === '国家') return { national: true, label: '全国' };

  const provinceMatch = matchProvince(index, label);
  if (!provinceMatch) {
    return { unknown: true, label };
  }
  const { alias, province } = provinceMatch;
  const rest = label.slice(alias.length);
  const base = {
    national: false,
    unknown: false,
    provinceCode: province.code,
    provinceName: province.name,
    cityCode: '',
    cityName: '',
    districtCode: '',
    districtName: '',
    label: province.name,
  };

  if (!rest) return base;

  if (MUNICIPALITIES.has(province.name)) {
    const found = matchMunicipalityDistrict(province, rest);
    if (found) {
      return {
        ...base,
        cityCode: found.city.code,
        cityName: found.city.name,
        districtCode: found.district.code,
        districtName: found.district.name,
        label: `${province.name}${found.district.name}`,
      };
    }
    return base;
  }

  const cityMatch = matchCity(province, rest);
  if (!cityMatch) return base;
  const afterCity = rest.slice(cityMatch.alias.length);
  const cityBase = {
    ...base,
    cityCode: cityMatch.city.code,
    cityName: cityMatch.city.name,
    label: `${province.name}${cityMatch.city.name}`,
  };
  if (!afterCity) return cityBase;
  const districtMatch = matchDistrict(cityMatch.city, afterCity);
  if (districtMatch) {
    return {
      ...cityBase,
      districtCode: districtMatch.district.code,
      districtName: districtMatch.district.name,
      label: `${province.name}${cityMatch.city.name}${districtMatch.district.name}`,
    };
  }
  return cityBase;
}

export function resolveDocRegion(index, doc) {
  if (doc?._regionInfo) return doc._regionInfo;
  const codes = doc?.regionCodes;
  if (codes && index) {
    const province = index.provinceByCode.get(codes.province);
    if (province) {
      const city = codes.city ? index.cityByCode.get(codes.city) : null;
      const district = codes.district ? index.districtByCode.get(codes.district) : null;
      if (!city || city.provinceCode === province.code) {
        return {
          national: false,
          unknown: false,
          provinceCode: province.code,
          provinceName: province.name,
          cityCode: city?.code || '',
          cityName: city?.name || '',
          districtCode: district?.code || '',
          districtName: district?.name || '',
          label: [province.name, city?.name, district?.name].filter(Boolean).join(''),
        };
      }
    }
  }
  if (doc?.region && typeof doc.region === 'object') {
    return resolveDocRegion(index, { regionCodes: doc.region });
  }
  return parseRegionLabel(index, doc?.region || '');
}

export function docMatchesRegion(regionInfo, selection) {
  if (!isRegionActive(selection)) return true;
  if (!regionInfo || regionInfo.unknown) return false;
  if (regionInfo.national) return true;
  if (selection.province && regionInfo.provinceCode !== selection.province) return false;
  if (selection.city) {
    if (regionInfo.cityCode && regionInfo.cityCode !== selection.city) return false;
  }
  if (selection.district) {
    if (regionInfo.districtCode && regionInfo.districtCode !== selection.district) return false;
  }
  return true;
}

export function alertMatchesRegion(regionInfo, selection) {
  if (!isRegionActive(selection)) return true;
  if (!regionInfo || regionInfo.unknown || regionInfo.national) return false;
  if (selection.province && regionInfo.provinceCode !== selection.province) return false;
  if (selection.city && regionInfo.cityCode && regionInfo.cityCode !== selection.city) return false;
  if (selection.district && regionInfo.districtCode && regionInfo.districtCode !== selection.district) return false;
  return true;
}

export function regionLabel(index, selection) {
  if (!isRegionActive(selection)) return '全国';
  const province = index?.provinceByCode.get(selection.province);
  const city = index?.cityByCode.get(selection.city);
  const district = index?.districtByCode.get(selection.district);
  const parts = [];
  if (province) parts.push(province.name);
  if (city && city.name !== province?.name) parts.push(city.name);
  if (district) parts.push(district.name);
  return parts.filter(Boolean).join(' / ') || '全国';
}

export function selectionFromQuery(query = {}) {
  return {
    province: query.province || '',
    city: query.city || '',
    district: query.district || '',
  };
}
