/**
 * GPS origin calibration: map a vector point to real-world GPS coordinates.
 * With scale + north + GPS origin, you can convert any vector point to lat/lon.
 */

/**
 * Earth radius in meters (WGS-84 mean radius).
 */
const EARTH_RADIUS_M = 6371000;

/**
 * Get GPS origin from SVG root, or null if not set.
 * @param {SVGSVGElement} root
 * @returns {null | {x: number, y: number, lat: number, lon: number}}
 */
export function getGpsOrigin(root) {
  const x = parseFloat(root.getAttribute('data-gps-origin-x'));
  const y = parseFloat(root.getAttribute('data-gps-origin-y'));
  const lat = parseFloat(root.getAttribute('data-gps-origin-lat'));
  const lon = parseFloat(root.getAttribute('data-gps-origin-lon'));

  if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(lat) && Number.isFinite(lon)) {
    return { x, y, lat, lon };
  }
  return null;
}

/**
 * Set GPS origin on SVG root.
 * @param {SVGSVGElement} root
 * @param {number} x - vector x coordinate
 * @param {number} y - vector y coordinate
 * @param {number} lat - latitude (decimal degrees, -90 to 90)
 * @param {number} lon - longitude (decimal degrees, -180 to 180)
 */
export function setGpsOrigin(root, x, y, lat, lon) {
  root.setAttribute('data-gps-origin-x', x.toString());
  root.setAttribute('data-gps-origin-y', y.toString());
  root.setAttribute('data-gps-origin-lat', lat.toFixed(8));
  root.setAttribute('data-gps-origin-lon', lon.toFixed(8));
}

/**
 * Reset (remove) GPS origin from SVG root.
 * @param {SVGSVGElement} root
 */
export function resetGpsOrigin(root) {
  root.removeAttribute('data-gps-origin-x');
  root.removeAttribute('data-gps-origin-y');
  root.removeAttribute('data-gps-origin-lat');
  root.removeAttribute('data-gps-origin-lon');
}

/**
 * Convert a vector point to GPS coordinates using stored origin, scale, and north.
 * Requires scale and north to be calibrated.
 * @param {SVGSVGElement} root
 * @param {number} vx - vector x
 * @param {number} vy - vector y
 * @returns {{lat: number, lon: number} | null} GPS coordinates or null if origin/scale/north not set
 */
export function vectorToGPS(root, vx, vy) {
  const gpsOrigin = getGpsOrigin(root);
  if (!gpsOrigin) return null;

  const metersPerUnit = parseFloat(root.getAttribute('data-meters-per-unit'));
  if (!Number.isFinite(metersPerUnit) || metersPerUnit <= 0) return null;

  const northBearing = parseFloat(root.getAttribute('data-north-bearing')) || 0;

  // Offset from origin in vector units
  const dx = vx - gpsOrigin.x;
  const dy = vy - gpsOrigin.y;

  // Convert to meters (screen: Y down, math: Y up, so negate dy)
  const mx = dx * metersPerUnit;
  const my = -dy * metersPerUnit;

  // Apply north rotation: rotate by north bearing (compass bearing to screen coords)
  // North bearing: 0° = up (north), 90° = right (east)
  // Math coords: 0° = right (east), 90° = up (north)
  // Need to convert: screen_angle = 90 - bearing (in math coords)
  const angleRad = ((90 - northBearing) * Math.PI) / 180;
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  const mx_rotated = mx * cos - my * sin;
  const my_rotated = mx * sin + my * cos;

  // Apply offset in lat/lon (approximate: use vincenty or simple spherical)
  const lat = gpsOrigin.lat + (my_rotated / EARTH_RADIUS_M) * (180 / Math.PI);
  const lon =
    gpsOrigin.lon +
    ((mx_rotated / EARTH_RADIUS_M) * (180 / Math.PI)) /
      Math.cos((gpsOrigin.lat * Math.PI) / 180);

  return { lat, lon };
}

/**
 * Convert GPS coordinates to vector using stored origin, scale, and north.
 * Inverse of vectorToGPS.
 * @param {SVGSVGElement} root
 * @param {number} lat - latitude
 * @param {number} lon - longitude
 * @returns {{x: number, y: number} | null} Vector coordinates or null if origin/scale/north not set
 */
export function gpsToVector(root, lat, lon) {
  const gpsOrigin = getGpsOrigin(root);
  if (!gpsOrigin) return null;

  const metersPerUnit = parseFloat(root.getAttribute('data-meters-per-unit'));
  if (!Number.isFinite(metersPerUnit) || metersPerUnit <= 0) return null;

  const northBearing = parseFloat(root.getAttribute('data-north-bearing')) || 0;

  // Offset from origin in lat/lon
  const dlat = lat - gpsOrigin.lat;
  const dlon = lon - gpsOrigin.lon;

  // Convert to meters
  const my = (dlat / 180) * Math.PI * EARTH_RADIUS_M;
  const mx =
    ((dlon / 180) * Math.PI * EARTH_RADIUS_M) *
    Math.cos((gpsOrigin.lat * Math.PI) / 180);

  // Reverse north rotation
  const angleRad = ((90 - northBearing) * Math.PI) / 180;
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  const mx_screen = mx * cos + my * sin;
  const my_screen = -mx * sin + my * cos;

  // Convert to vector units
  const dx = mx_screen / metersPerUnit;
  const dy = -my_screen / metersPerUnit;

  return {
    x: gpsOrigin.x + dx,
    y: gpsOrigin.y + dy,
  };
}

/**
 * Format GPS coordinates as degrees/minutes/seconds or decimal degrees.
 * @param {number} lat - latitude
 * @param {number} lon - longitude
 * @param {string} format - 'dms' or 'decimal' (default: 'decimal')
 * @returns {string}
 */
export function formatGPS(lat, lon, format = 'decimal') {
  if (format === 'dms') {
    return `${latToDMS(lat)} ${lonToDMS(lon)}`;
  }
  return `${lat.toFixed(6)}, ${lon.toFixed(6)}`;
}

/**
 * Convert latitude to degrees/minutes/seconds.
 * @param {number} lat
 * @returns {string}
 */
function latToDMS(lat) {
  const isNegative = lat < 0;
  const abs = Math.abs(lat);
  const d = Math.floor(abs);
  const m = Math.floor((abs - d) * 60);
  const s = (((abs - d) * 60 - m) * 60).toFixed(2);
  const dir = isNegative ? 'S' : 'N';
  return `${d}° ${m}' ${s}" ${dir}`;
}

/**
 * Convert longitude to degrees/minutes/seconds.
 * @param {number} lon
 * @returns {string}
 */
function lonToDMS(lon) {
  const isNegative = lon < 0;
  const abs = Math.abs(lon);
  const d = Math.floor(abs);
  const m = Math.floor((abs - d) * 60);
  const s = (((abs - d) * 60 - m) * 60).toFixed(2);
  const dir = isNegative ? 'W' : 'E';
  return `${d}° ${m}' ${s}" ${dir}`;
}

/**
 * Request GPS coordinates from device (mobile geolocation).
 * @returns {Promise<{lat: number, lon: number}>}
 */
export async function requestDeviceGPS() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('Geolocation not supported on this device'));
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (position) => {
        resolve({
          lat: position.coords.latitude,
          lon: position.coords.longitude,
        });
      },
      (error) => {
        reject(error);
      },
      {
        enableHighAccuracy: true,
        timeout: 10000,
        maximumAge: 0,
      }
    );
  });
}

/**
 * Parse a GPS string input (supports decimal or DMS formats).
 * Returns {lat, lon} or throws if invalid.
 * @param {string} latStr - latitude string
 * @param {string} lonStr - longitude string
 * @returns {{lat: number, lon: number}}
 */
export function parseGPS(latStr, lonStr) {
  const lat = parseLatitude(latStr);
  const lon = parseLongitude(lonStr);

  if (lat < -90 || lat > 90) {
    throw new Error('Latitude must be between -90 and 90');
  }
  if (lon < -180 || lon > 180) {
    throw new Error('Longitude must be between -180 and 180');
  }

  return { lat, lon };
}

/**
 * Parse latitude from decimal or DMS format.
 * @param {string} str
 * @returns {number}
 */
function parseLatitude(str) {
  str = str.trim().toUpperCase();
  let sign = 1;
  if (str.includes('S')) sign = -1;
  str = str.replace(/[NSEW°'"]/g, ' ').trim();

  const parts = str.split(/[\s,]+/).filter((p) => p);
  if (parts.length === 0) throw new Error('Invalid latitude format');

  const d = parseFloat(parts[0]);
  if (!Number.isFinite(d)) throw new Error('Invalid degree value');

  if (parts.length === 1) return sign * d;

  const m = parseFloat(parts[1]);
  if (!Number.isFinite(m)) throw new Error('Invalid minute value');

  if (parts.length === 2) return sign * (d + m / 60);

  const s = parseFloat(parts[2]);
  if (!Number.isFinite(s)) throw new Error('Invalid second value');

  return sign * (d + m / 60 + s / 3600);
}

/**
 * Parse longitude from decimal or DMS format.
 * @param {string} str
 * @returns {number}
 */
function parseLongitude(str) {
  str = str.trim().toUpperCase();
  let sign = 1;
  if (str.includes('W')) sign = -1;
  str = str.replace(/[NSEW°'"]/g, ' ').trim();

  const parts = str.split(/[\s,]+/).filter((p) => p);
  if (parts.length === 0) throw new Error('Invalid longitude format');

  const d = parseFloat(parts[0]);
  if (!Number.isFinite(d)) throw new Error('Invalid degree value');

  if (parts.length === 1) return sign * d;

  const m = parseFloat(parts[1]);
  if (!Number.isFinite(m)) throw new Error('Invalid minute value');

  if (parts.length === 2) return sign * (d + m / 60);

  const s = parseFloat(parts[2]);
  if (!Number.isFinite(s)) throw new Error('Invalid second value');

  return sign * (d + m / 60 + s / 3600);
}
