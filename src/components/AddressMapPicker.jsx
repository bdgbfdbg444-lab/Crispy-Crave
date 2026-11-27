import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { MapPin, Navigation, Building2, Home, Layers, Check, AlertCircle, Search, Info } from 'lucide-react';

// Custom SVG Leaflet Pin Icon to avoid missing asset paths
const pinIconSvg = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="36" height="36">
  <path fill="#EF4444" stroke="#FFFFFF" stroke-width="1.5" d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7z"/>
  <circle cx="12" cy="9" r="3" fill="#FFFFFF"/>
</svg>`;

const customIcon = L.divIcon({
  html: pinIconSvg,
  className: 'custom-map-pin',
  iconSize: [36, 36],
  iconAnchor: [18, 36],
  popupAnchor: [0, -36]
});

import { 
  ALEXANDRIA_DISTRICTS, 
  normalizeArabic, 
  calculateDistanceKm, 
  formatAddressDetails,
  isPointInPolygon
} from '../utils/addressUtils';
export * from '../utils/addressUtils';

export default function AddressMapPicker({
  value,
  onChange,
  zonesList = [],
  lang = 'ar',
  disabled = false,
  isCatering = false
}) {
  const mapContainerRef = useRef(null);
  const mapInstanceRef = useRef(null);
  const markerRef = useRef(null);
  const debounceTimerRef = useRef(null);

  const [locatingGps, setLocatingGps] = useState(false);
  const [geocoding, setGeocoding] = useState(false);
  const [gpsError, setGpsError] = useState('');
  const [detectedZoneName, setDetectedZoneName] = useState('');
  const [rawAreaName, setRawAreaName] = useState('');
  const [isOutOfZone, setIsOutOfZone] = useState(false);
  const [allowManualOverride, setAllowManualOverride] = useState(false);

  // Search Bar State
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [isSearching, setIsSearching] = useState(false);
  const searchDebounceRef = useRef(null);

  const handleSearchChange = (val) => {
    setSearchQuery(val);
    if (!val || val.trim().length < 3) {
      setSearchResults([]);
      setIsSearching(false);
      return;
    }

    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    setIsSearching(true);

    searchDebounceRef.current = setTimeout(async () => {
      try {
        const q = isCatering ? val.trim() : (val.trim() + ' الإسكندرية');
        const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(q)}&accept-language=ar&countrycodes=eg&limit=5`, {
          headers: { 'Accept-Language': 'ar' }
        });
        const data = await res.json();
        if (Array.isArray(data)) {
          setSearchResults(data);
        }
      } catch (err) {
        console.warn('Map search error:', err);
      } finally {
        setIsSearching(false);
      }
    }, 400);
  };

  const handleSelectSearchResult = (item) => {
    const lat = parseFloat(item.lat);
    const lng = parseFloat(item.lon);
    if (mapInstanceRef.current && markerRef.current) {
      mapInstanceRef.current.setView([lat, lng], 17);
      markerRef.current.setLatLng([lat, lng]);
    }
    setSearchQuery(item.display_name.split(',')[0]);
    setSearchResults([]);
    reverseGeocode(lat, lng);
  };

  // Local state for individual fields initialized from value
  const combinedText = `${value?.street || ''} ${value?.landmark || ''} ${value?.fullAddress || ''}`;
  const [formData, setFormData] = useState({
    street: value?.street || '',
    building: value?.building || '',
    floor: value?.floor || '',
    apartment: value?.apartment || '',
    landmark: value?.landmark || '',
    zone: value?.zone || '',
    lat: value?.lat || 31.2001,
    lng: value?.lng || 29.9187,
    mapsUrl: value?.mapsUrl || ''
  });

  useEffect(() => {
    if (value) {
      setFormData(prev => ({
        ...prev,
        ...value
      }));
    }
  }, [value]);

  const updateParent = (updated) => {
    setFormData(updated);
    const fullAddress = formatAddressDetails(updated);
    const mapsUrl = updated.lat && updated.lng ? `https://maps.google.com/?q=${updated.lat},${updated.lng}` : '';
    if (onChange) {
      onChange({
        ...updated,
        fullAddress,
        mapsUrl
      });
    }
  };

  // Reverse geocoding function with Alexandria Geofencing
  // Reverse geocoding function with Alexandria Geofencing
  const reverseGeocode = async (lat, lng) => {
    setGeocoding(true);
    setGpsError('');

    // Check Alexandria bounds (Lat ~ 30.85 to 31.45, Lng ~ 29.50 to 30.40)
    const isInsideAlexandria = lat >= 30.85 && lat <= 31.45 && lng >= 29.50 && lng <= 30.40;
    if (!isInsideAlexandria && !isCatering) {
      setGpsError(lang === 'en' ? '⚠️ Pin is outside Alexandria delivery boundaries.' : '⚠️ موقع الدبوس يقع خارج نطاق محافظة الإسكندرية ومناطق توصيل المطعم.');
    }

    // Tier 0: Direct Polygon Geofencing boundary check (highest precision - 100% authoritative)
    let zoneDetected = '';
    for (const z of zonesList) {
      const polyRaw = z.polygonCoordinatesJson || z.polygonCoordinates;
      if (polyRaw && isPointInPolygon({ lat, lng }, polyRaw)) {
        zoneDetected = z.name;
        break;
      }
    }

    let streetName = '';
    let neighborhoodName = '';
    let normSearchPool = '';

    // Non-blocking reverse geocoding for street name and neighborhood
    try {
      let data = null;

      // 1. Try Nominatim with 3s timeout
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3000);
        const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&accept-language=ar`, {
          headers: { 'Accept-Language': 'ar' },
          signal: controller.signal
        });
        clearTimeout(timeoutId);
        if (res.ok) {
          data = await res.json();
        }
      } catch (nomErr) {
        console.warn('Nominatim reverse geocode blocked/failed, trying CORS fallback...', nomErr);
      }

      // 2. Try BigDataCloud (CORS-friendly free reverse geocoding) if Nominatim failed
      if (!data) {
        try {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 3000);
          const res = await fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lng}&localityLanguage=ar`, {
            signal: controller.signal
          });
          clearTimeout(timeoutId);
          if (res.ok) {
            const bdcData = await res.json();
            if (bdcData) {
              data = {
                address: {
                  road: bdcData.locality || '',
                  suburb: bdcData.locality || '',
                  district: bdcData.city || '',
                  city_district: bdcData.principalSubdivision || ''
                },
                display_name: [bdcData.locality, bdcData.city, bdcData.principalSubdivision].filter(Boolean).join(', ')
              };
            }
          }
        } catch (bdcErr) {
          console.warn('Fallback reverse geocode also failed:', bdcErr);
        }
      }

      if (data && data.address) {
        const addr = data.address;
        streetName = addr.road || addr.pedestrian || addr.street || '';
        neighborhoodName = addr.suburb || addr.neighbourhood || addr.quarter || addr.city_district || addr.district || '';
        setRawAreaName(neighborhoodName);

        const searchPool = [
          streetName,
          addr.road,
          addr.suburb,
          addr.neighbourhood,
          addr.quarter,
          addr.city_district,
          addr.district,
          data.display_name
        ].filter(Boolean).join(' ');

        normSearchPool = normalizeArabic(searchPool);
      }
    } catch (fetchErr) {
      console.warn('Geocoding fetch error:', fetchErr);
    }

    // 3. Offline Alexandria Districts Fallback (Nearest District by Lat/Lng)
    if (!neighborhoodName) {
      let minD = 9999;
      let nearestDistrict = '';
      for (const [dName, dInfo] of Object.entries(ALEXANDRIA_DISTRICTS)) {
        if (dInfo.center) {
          const d = calculateDistanceKm(lat, lng, dInfo.center.lat, dInfo.center.lng);
          if (d < minD) {
            minD = d;
            nearestDistrict = dName;
          }
        }
      }
      if (minD <= 5.0) {
        neighborhoodName = nearestDistrict;
        setRawAreaName(nearestDistrict);
        normSearchPool = normalizeArabic(nearestDistrict);
      }
    }

    // Catering Mode shortcut
    if (isCatering) {
      const cateringZone = zoneDetected || neighborhoodName || (lang === 'en' ? 'Event Location' : 'موقع المناسبة المحدد');
      setDetectedZoneName(cateringZone);
      setIsOutOfZone(false);
      setGpsError('');

      const next = {
        ...formData,
        lat,
        lng,
        mapsUrl: `https://maps.google.com/?q=${lat},${lng}`,
        street: streetName || formData.street,
        zone: cateringZone,
        isOutOfZone: false
      };
      updateParent(next);
      setGeocoding(false);
      return;
    }

    // Tier 1: Match by district knowledge base (subAreas & radius) ONLY for zones WITHOUT a custom polygon
    if (!zoneDetected) {
      for (const z of zonesList) {
        if (z.polygonCoordinatesJson || z.polygonCoordinates) continue;

        const normZName = normalizeArabic(z.name || '');
        const districtKey = Object.keys(ALEXANDRIA_DISTRICTS).find(k => {
          const d = ALEXANDRIA_DISTRICTS[k];
          return normalizeArabic(k) === normZName || d.aliases.some(a => normalizeArabic(a) === normZName);
        });

        if (districtKey) {
          const districtInfo = ALEXANDRIA_DISTRICTS[districtKey];

          // 1. Check if any subArea matches the street or address pool
          if (normSearchPool) {
            const hasSubAreaMatch = districtInfo.subAreas.some(sub => normSearchPool.includes(normalizeArabic(sub)));
            if (hasSubAreaMatch) {
              zoneDetected = z.name;
              break;
            }
          }

          // 2. Check if pin coordinates are within district radius
          if (lat && lng && districtInfo.center) {
            const dist = calculateDistanceKm(lat, lng, districtInfo.center.lat, districtInfo.center.lng);
            if (dist <= districtInfo.radiusKm) {
              zoneDetected = z.name;
              break;
            }
          }
        }
      }
    }

    // Tier 2: Fallback to token text matching ONLY for zones WITHOUT a custom polygon
    if (!zoneDetected && normSearchPool) {
      for (const z of zonesList) {
        if (z.polygonCoordinatesJson || z.polygonCoordinates) continue;

        const normZoneName = normalizeArabic(z.name || '');
        const tokens = normZoneName.split(/\s+/).filter(t => t.length > 2);
        const matched = tokens.length > 0 && tokens.some(t => normSearchPool.includes(t));
        if (matched) {
          zoneDetected = z.name;
          break;
        }
      }
    }

    // Update UI states
    setDetectedZoneName(zoneDetected);

    if (!zoneDetected) {
      setIsOutOfZone(true);
      setGpsError(neighborhoodName ? (lang === 'en' ? `⚠️ This location is in (${neighborhoodName}) which is Out of Delivery Zone.` : `⚠️ هذا الموقع يقع في (${neighborhoodName}) وهي خارج نطاق التوصيل المتاح حالياً.`) : (lang === 'en' ? '⚠️ This location is outside our delivery zones.' : '⚠️ هذا الموقع خارج نطاق مناطق التوصيل المتاحة للمطعم.'));
    } else {
      setIsOutOfZone(false);
      setGpsError('');
    }

    // 100% GUARANTEED updateParent call
    const next = {
      ...formData,
      lat,
      lng,
      mapsUrl: `https://maps.google.com/?q=${lat},${lng}`,
      street: streetName || formData.street,
      zone: zoneDetected || (allowManualOverride ? formData.zone : ''),
      isOutOfZone: !zoneDetected
    };
    updateParent(next);
    setGeocoding(false);
  };

  // Initialize Map
  useEffect(() => {
    if (!mapContainerRef.current) return;
    if (mapInstanceRef.current) return; // already initialized

    const savedLat = typeof window !== 'undefined' ? parseFloat(localStorage.getItem('bb_last_known_lat')) : null;
    const savedLng = typeof window !== 'undefined' ? parseFloat(localStorage.getItem('bb_last_known_lng')) : null;
    const initialLat = formData.lat || (!isNaN(savedLat) && savedLat ? savedLat : 31.2001);
    const initialLng = formData.lng || (!isNaN(savedLng) && savedLng ? savedLng : 29.9187);

    const map = L.map(mapContainerRef.current, {
      center: [initialLat, initialLng],
      zoom: 14,
      attributionControl: false
    });

    L.tileLayer('https://{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}', {
      maxZoom: 20,
      subdomains: ['mt0', 'mt1', 'mt2', 'mt3']
    }).addTo(map);

    const marker = L.marker([initialLat, initialLng], {
      icon: customIcon,
      draggable: true
    }).addTo(map);

    marker.on('dragend', () => {
      const pos = marker.getLatLng();
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = setTimeout(() => {
        reverseGeocode(pos.lat, pos.lng);
      }, 500);
    });

    map.on('click', (e) => {
      marker.setLatLng(e.latlng);
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = setTimeout(() => {
        reverseGeocode(e.latlng.lat, e.latlng.lng);
      }, 500);
    });

    mapInstanceRef.current = map;
    markerRef.current = marker;

    if (!formData.zone && initialLat && initialLng) {
      reverseGeocode(initialLat, initialLng);
    }

    if (!formData.zone && initialLat && initialLng) {
      reverseGeocode(initialLat, initialLng);
    }

    return () => {
      map.remove();
      mapInstanceRef.current = null;
    };
  }, []);

  
  // Render delivery zone polygons on map
  useEffect(() => {
    if (!mapInstanceRef.current || !zonesList || zonesList.length === 0 || isCatering) return;
    const map = mapInstanceRef.current;
    const layers = [];

    zonesList.forEach(z => {
      const raw = z.polygonCoordinatesJson || z.polygonCoordinates;
      if (!raw) return;
      try {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (Array.isArray(parsed) && parsed.length >= 3) {
          const latLngs = parsed.map(pt => [
            typeof pt.lat === 'number' ? pt.lat : pt[0],
            typeof pt.lng === 'number' ? pt.lng : pt[1]
          ]);
          const poly = L.polygon(latLngs, {
            color: '#059669',
            weight: 2,
            opacity: 0.85,
            fillColor: '#10B981',
            fillOpacity: 0.15
          }).addTo(map);

          poly.on('click', (e) => {
            const m = markerRef.current;
            if (m) m.setLatLng(e.latlng);
            if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
            debounceTimerRef.current = setTimeout(() => {
              reverseGeocode(e.latlng.lat, e.latlng.lng);
            }, 300);
          });
          poly.bindTooltip(`📍 ${z.name || ''}`, {
            permanent: false,
            direction: 'center',
            className: 'zone-map-tooltip'
          });
          layers.push(poly);
        }
      } catch (e) {
        console.warn('Error rendering zone polygon:', e);
      }
    });

    return () => {
      layers.forEach(l => map.removeLayer(l));
    };
  }, [zonesList]);

  // Update map marker when coordinates change externally
  useEffect(() => {
    if (mapInstanceRef.current && markerRef.current && formData.lat && formData.lng) {
      markerRef.current.setLatLng([formData.lat, formData.lng]);
    }
  }, [formData.lat, formData.lng]);

  // Handle GPS location click
  const handleGetLiveGps = () => {
    if (!navigator.geolocation) {
      setGpsError('متصفحك لا يدعم خاصية تحديد الموقع الجغرافي (GPS).');
      return;
    }

    setLocatingGps(true);
    setGpsError('');

    navigator.geolocation.getCurrentPosition(
      (position) => {
        const { latitude, longitude } = position.coords;
        if (mapInstanceRef.current && markerRef.current) {
          mapInstanceRef.current.setView([latitude, longitude], 17);
          markerRef.current.setLatLng([latitude, longitude]);
        }
        reverseGeocode(latitude, longitude);
        setLocatingGps(false);
      },
      (err) => {
        setLocatingGps(false);
        if (err.code === 1) {
          setGpsError('يرجى السماح بصلاحية الموقع (Location Permission) في المتصفح لتحديد مكانك.');
        } else {
          setGpsError('تعذر تحديد موقعك بدقة، يمكنك تحديد موقعك يدوياً على الخريطة.');
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 12000,
        maximumAge: 0
      }
    );
  };

  const handleFieldChange = (field, val) => {
    const updated = {
      ...formData,
      [field]: val
    };
    updateParent(updated);
  };

  return (
    <div className="space-y-4">
      {/* Map Card */}
      <div className="bg-black-surface border border-brand-red-dark/40 rounded-2xl p-3 overflow-hidden shadow-lg">
        <div className="flex items-center justify-between mb-2 px-1">
          <span className="text-xs font-bold text-text-light flex items-center gap-1.5">
            <MapPin size={15} className="text-brand-red" />
            {lang === 'en' ? 'Pin Delivery Location on Map' : 'حدد موقع التوصيل على الخريطة (أو حرك الدبوس)'}
          </span>
          <button
            type="button"
            onClick={handleGetLiveGps}
            disabled={locatingGps}
            className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-lg flex items-center gap-1.5 transition-all shadow-md active:scale-95 disabled:opacity-50"
          >
            <Navigation size={13} className={locatingGps ? 'animate-spin' : ''} />
            <span>{locatingGps ? (lang === 'en' ? 'Locating...' : 'جاري تحديد موقعك...') : (lang === 'en' ? 'Use Current GPS' : (lang === 'en' ? '📍 Current Location' : '📍 مكاني الحالي'))}</span>
          </button>
        </div>

        {/* Interactive Alexandria Street Search Bar */}
        <div className="relative mb-2.5">
          <div className="relative flex items-center">
            <Search size={15} className="absolute right-3 text-text-muted pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => handleSearchChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (searchResults.length > 0) {
                    handleSelectSearchResult(searchResults[0]);
                  }
                }
              }}
              placeholder={lang === 'en' ? '🔍 Search street, square, or landmark in Alexandria...' : '🔍 ابحث عن اسم الشارع، الميدان، أو المعلم في الإسكندرية...'}
              className="w-full bg-black-primary border border-brand-red-dark/40 text-text-light text-xs pr-9 pl-8 py-2.5 rounded-xl focus:outline-none focus:border-brand-red placeholder:text-text-muted/60 transition-all shadow-inner"
            />
            {isSearching && (
              <div className="absolute left-3 w-3.5 h-3.5 border-2 border-brand-red border-t-transparent rounded-full animate-spin"></div>
            )}
            {searchQuery && !isSearching && (
              <button 
                type="button" 
                onClick={() => { setSearchQuery(''); setSearchResults([]); }}
                className="absolute left-3 text-text-muted hover:text-white text-xs font-bold p-1"
              >
                ✕
              </button>
            )}
          </div>

          {/* Autocomplete Suggestions Dropdown */}
          {searchResults.length > 0 && (
            <div className="absolute top-full right-0 left-0 mt-1.5 bg-black-primary border border-brand-red/40 rounded-xl shadow-2xl z-50 max-h-48 overflow-y-auto divide-y divide-brand-red-dark/20 backdrop-blur-md">
              {searchResults.map((result, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => handleSelectSearchResult(result)}
                  className="w-full text-right px-3.5 py-2.5 hover:bg-black-surface text-xs text-text-light flex items-center gap-2 transition-colors group cursor-pointer"
                >
                  <MapPin size={13} className="text-brand-red shrink-0 group-hover:scale-125 transition-transform" />
                  <span className="truncate">{result.display_name}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* The Leaflet Map Canvas */}
        <div 
          ref={mapContainerRef} 
          className="w-full h-44 rounded-xl border border-brand-red-dark/30 z-0 cursor-crosshair relative"
          style={{ minHeight: '176px' }}
        />

        {geocoding && (
          <div className="mt-2 text-xs text-amber-400 font-semibold flex items-center gap-1">
            <div className="w-3 h-3 border-2 border-amber-400 border-t-transparent rounded-full animate-spin"></div>
            <span>{lang === 'en' ? 'Reading street and area details from map...' : 'جاري قراءة تفاصيل الشارع والمنطقة من الخريطة...'}</span>
          </div>
        )}

        {detectedZoneName && (
          <div className="mt-2 text-xs text-emerald-400 font-bold flex items-center gap-1">
            <Check size={14} />
            <span>{lang === 'en' ? 'Area auto-detected:' : 'تم تحديد المنطقة تلقائياً:'} {detectedZoneName}</span>
          </div>
        )}

        {gpsError && !isCatering && (
          <div className="mt-2 p-2 bg-red-500/10 border border-red-500/30 rounded-lg text-red-400 text-xs font-semibold flex items-center gap-1.5">
            <AlertCircle size={14} className="shrink-0" />
            <span>{gpsError}</span>
          </div>
        )}
      </div>

      {/* Structured Address Fields Grid */}
      <div className="space-y-3">
        {/* Smart Zone Box (Driven by Map Pin) */}
        <div>
          <div className="flex justify-between items-center mb-1.5">
            <label className="block text-xs font-bold text-text-light">
              {isCatering
                ? (lang === 'en' ? 'Event Area / City / Venue *' : 'منطقة أو مدينة المناسبة 📍 *')
                : (lang === 'en' ? 'Delivery Zone (Auto-detected from Map) *' : 'منطقة التوصيل (تُحدد تلقائياً من الخريطة 📍) *')}
            </label>
            {!isCatering && (
              <button 
                type="button" 
                onClick={() => setAllowManualOverride(!allowManualOverride)} 
                className="text-[11px] text-text-muted hover:text-brand-red underline"
              >
                {allowManualOverride ? (lang === 'en' ? 'Cancel Manual Edit' : 'إلغاء التعديل اليدوي') : (lang === 'en' ? 'Manual Area Edit' : 'تعديل يدوي للمنطقة')}
              </button>
            )}
          </div>

          {isCatering ? (
            <div className="space-y-2">
              <input
                type="text"
                required
                disabled={disabled}
                placeholder={lang === 'en' ? 'e.g. Sidi Bishr, Smouha, North Coast, Borg El Arab...' : 'مثال: سيدي بشر، سموحة، الساحل الشمالي، برج العرب...'}
                value={formData.zone}
                onChange={(e) => {
                  handleFieldChange('zone', e.target.value);
                  setIsOutOfZone(false);
                }}
                className="w-full bg-black-surface border border-brand-red-dark/30 text-text-light p-2.5 rounded-xl font-bold text-sm focus:outline-none focus:border-brand-red focus:ring-1 focus:ring-brand-red"
              />
              <div className="flex items-center justify-between bg-emerald-950/40 border border-emerald-500/40 px-3 py-2 rounded-xl">
                <div className="flex items-center gap-2">
                  <MapPin className="text-emerald-400 shrink-0" size={16} />
                  <span className="text-emerald-300 font-bold text-xs truncate">
                    {formData.zone || rawAreaName || (lang === 'en' ? 'Event Location Selected' : 'تم اختيار موقع المناسبة')}
                  </span>
                </div>
                <span className="text-[10.5px] bg-emerald-500/20 text-emerald-300 px-2.5 py-0.5 rounded-full font-bold shrink-0">
                  {lang === 'en' ? 'Venue Selected ✓' : 'موقع المناسبة المحدد ✓'}
                </span>
              </div>
              <p className="text-[11.5px] text-amber-300/90 bg-amber-500/10 border border-amber-500/20 rounded-lg p-2.5 flex items-center gap-2 font-medium">
                <Info size={15} className="shrink-0 text-amber-400" />
                <span>
                  {lang === 'en'
                    ? 'All locations across Alexandria, North Coast, and beyond are welcomed. Our catering team will review the venue distance and coordinate logistics with you upon receiving the request.'
                    : 'يمكنك اختيار أي مكان لمناسبتك؛ ستقوم إدارة الكيترينج بمراجعة موقع وتجهيزات التوصيل والتأكيد معكم هاتفياً فور استلام الطلب.'}
                </span>
              </p>
            </div>
          ) : allowManualOverride ? (
            <select
              required
              disabled={disabled}
              value={formData.zone}
              onChange={(e) => {
                handleFieldChange('zone', e.target.value);
                setIsOutOfZone(!e.target.value);
              }}
              className="w-full bg-black-surface border border-brand-red-dark/30 text-text-light p-2.5 rounded-xl font-bold text-sm focus:outline-none focus:border-brand-red focus:ring-1 focus:ring-brand-red"
            >
              <option value="">{lang === 'en' ? '-- Select Area --' : '-- اختر المنطقة السكنية --'}</option>
              {zonesList.map(z => (
                <option key={z.id || z.name} value={z.name}>{z.name}</option>
              ))}
            </select>
          ) : (
            <div>
              {formData.zone ? (
                <div className="flex items-center justify-between bg-emerald-950/40 border border-emerald-500/40 px-3.5 py-2.5 rounded-xl">
                  <div className="flex items-center gap-2">
                    <MapPin className="text-emerald-400" size={18} />
                    <span className="text-emerald-300 font-bold text-sm">{formData.zone}</span>
                  </div>
                  <span className="text-[11px] bg-emerald-500/20 text-emerald-300 px-2 py-0.5 rounded font-bold">
                    {lang === 'en' ? 'Delivery Available ✓' : 'مغطاة بالتوصيل ✓'}
                  </span>
                </div>
              ) : (
                <div className="flex items-center justify-between bg-red-950/40 border border-red-500/40 px-3.5 py-2.5 rounded-xl">
                  <div className="flex items-center gap-2">
                    <AlertCircle className="text-red-400 shrink-0" size={18} />
                    <span className="text-red-300 font-bold text-xs">
                      {rawAreaName ? (lang === 'en' ? `Out of Delivery Zone (${rawAreaName})` : `خارج نطاق التوصيل (${rawAreaName})`) : (lang === 'en' ? 'Move pin to select area' : 'حرك الدبوس لتحديد منطقتك')}
                    </span>
                  </div>
                  <span className="text-[11px] bg-red-500/20 text-red-300 px-2 py-0.5 rounded font-bold">
                    {lang === 'en' ? 'Unavailable ✕' : 'غير متاح ✕'}
                  </span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Street Name */}
        <div>
          <label className="block text-xs font-bold text-text-light mb-1.5">
            {lang === 'en' ? 'Street Name *' : 'اسم الشارع *'}
          </label>
          <input
            type="text"
            required
            placeholder={lang === 'en' ? 'e.g. Fawzy Moaz St.' : 'مثال: شارع فوزي معاذ'}
            value={formData.street}
            onChange={(e) => handleFieldChange('street', e.target.value)}
            className="w-full bg-black-surface border border-brand-red-dark/30 text-text-light p-2.5 rounded-xl text-sm focus:outline-none focus:border-brand-red focus:ring-1 focus:ring-brand-red"
          />
        </div>

        {/* Building, Floor, Apartment Grid */}
        <div className="grid grid-cols-3 gap-2">
          <div>
            <label className="block text-xs font-bold text-text-light mb-1.5">
              {lang === 'en' ? 'Building *' : 'رقم/اسم العمارة *'}
            </label>
            <input
              type="text"
              required
              placeholder={lang === "en" ? "e.g., Bldg 15" : "مثال: عمارة 15"}
              value={formData.building}
              onChange={(e) => handleFieldChange('building', e.target.value)}
              className="w-full bg-black-surface border border-brand-red-dark/30 text-text-light p-2.5 rounded-xl text-sm focus:outline-none focus:border-brand-red focus:ring-1 focus:ring-brand-red"
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-text-light mb-1.5">
              {lang === 'en' ? 'Floor *' : 'الدور *'}
            </label>
            <input
              type="text"
              required
              placeholder={lang === "en" ? "e.g., 4" : "مثال: 4"}
              value={formData.floor}
              onChange={(e) => handleFieldChange('floor', e.target.value)}
              className="w-full bg-black-surface border border-brand-red-dark/30 text-text-light p-2.5 rounded-xl text-sm focus:outline-none focus:border-brand-red focus:ring-1 focus:ring-brand-red"
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-text-light mb-1.5">
              {lang === 'en' ? 'Apartment *' : 'رقم الشقة *'}
            </label>
            <input
              type="text"
              required
              placeholder={lang === "en" ? "e.g., 8" : "مثال: 8"}
              value={formData.apartment}
              onChange={(e) => handleFieldChange('apartment', e.target.value)}
              className="w-full bg-black-surface border border-brand-red-dark/30 text-text-light p-2.5 rounded-xl text-sm focus:outline-none focus:border-brand-red focus:ring-1 focus:ring-brand-red"
            />
          </div>
        </div>

        {/* Landmark (Optional) */}
        <div>
          <label className="block text-xs font-bold text-text-muted mb-1.5">
            {lang === 'en' ? 'Landmark (Optional)' : 'علامة مميزة (اختياري للطيار)'}
          </label>
          <input
            type="text"
            placeholder={lang === 'en' ? 'e.g. Near Khalil Pharmacy' : 'مثال: بجوار صيدلية خليل، أمام المسجد'}
            value={formData.landmark}
            onChange={(e) => handleFieldChange('landmark', e.target.value)}
            className="w-full bg-black-surface border border-brand-red-dark/30 text-text-light p-2.5 rounded-xl text-sm focus:outline-none focus:border-brand-red focus:ring-1 focus:ring-brand-red"
          />
        </div>
      </div>
    </div>
  );
}
