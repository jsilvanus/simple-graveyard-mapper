# Multi-Point Map Calibration System Design

**Status:** Design Phase (Documentation Only)  
**Target Accuracy:** 10 cm (0.1 m)  
**Date:** 2026-12-12  
**Author:** Copilot + jsilvanus

## Executive Summary

Paper graveyards maps digitized via camera photography introduce **non-uniform spatial errors** across the map. Single-point GPS calibration cannot correct these errors. This document proposes a **multi-point control point calibration layer** to achieve 10cm accuracy across the entire mapped area.

---

## Problem Statement

### Paper-to-Digital Pipeline Distortions

The map digitization process introduces multiple sources of error:

```
Paper Map (physical)
    ↓ (photography)
    ├─ Perspective distortion (camera angle not perpendicular)
    ├─ Lens distortion (barrel/pincushion effects)
    └─ Lighting/focus artifacts
    ↓ (image stitching/georeferencing)
PNG/SVG Background
    ├─ Slight misalignment if multiple photos stitched
    └─ Scale/rotation variations between sections
    ↓ (manual tracing)
Vector Map (graves, sections, rows)
    └─ Traced to imperfect background, inheriting all distortions
```

### Paper Alignment Issues

The original paper maps themselves are not perfectly aligned:

- **Multiple sheets taped/glued together** → misalignment at seams
- **Different drawing periods** → scale/style variations
- **Fading/damage over decades** → hard to align accurately
- **Survey vs. hand-drawn** → different coordinate systems possible

### Current Limitation

**Current system (Scale + North + GPS Origin):**

```
Vector coordinate (x, y)
  → Apply global scale (1 unit = X meters)
  → Apply global north rotation (bearing Y°)
  → Offset by GPS origin
  → GPS coordinate (lat, lon)
```

**Accuracy profile:**

- Near GPS origin point: ±2m (good)
- 100m away: ±5-10m (acceptable)
- 200m+ away: ±15-30m (poor, error accumulates)
- Across full large cemetery: Varies wildly by location

**Root cause:** Single transformation cannot correct local distortions. What if cemetery section A has 10° rotation error, but section B has 2m scale error? Single transformation cannot fix both simultaneously.

### Target Accuracy: 10cm

**Why 10cm?**

- Grave plots typically 1-2m wide
- Need to distinguish between adjacent graves reliably
- Mobile users expect grave location within walking distance accuracy
- Current ±2-10m unacceptable for precise grave identification

---

## Proposed Solution: Multi-Point Calibration Layer

### Architecture Overview

**Add a new transformation layer between vector space and GPS space:**

```
Current (Global Transforms):
├─ data-meters-per-unit: 1 unit = X meters
├─ data-north-bearing: Y°
└─ data-gps-origin: (x, y) → (lat, lon)

NEW → Control Points Mapping Layer:
├─ N control points (N ≥ 4)
│  └─ Each: (vector-x, vector-y) ↔ (gps-lat, gps-lon)
├─ Transformation model selector
│  ├─ Affine (4-9 points)
│  ├─ Polynomial (6+ points)
│  └─ Thin Plate Spline (10+ points)
└─ Solver: Least-squares fit for best transformation
```

**Transform selection logic:**

```
if no control points present:
  use current system (GPS origin + scale + north)
else if 4+ control points present:
  solve affine transformation (default)
  measure residual error per point
  if error too high AND N ≥ 6:
    optionally upgrade to polynomial
  if error too high AND N ≥ 10:
    suggest TPS or add more points
```

### Three Transformation Models

#### 1. Affine Transformation (Recommended Start)

**Matrix form:**

```
[ x' ]   [ a  b  tx ]   [ x ]
[ y' ] = [ c  d  ty ] × [ y ]
[ 1  ]   [ 0  0   1 ]   [ 1 ]
```

**What it corrects:**

- Translation (offset)
- Rotation (uniform across map)
- Non-uniform scaling (different scales in X vs Y)
- Skewing (shear/parallelogram distortion)

**Use case:** Paper sheet slightly rotated, or camera tilt on level ground

**Minimum points:** 4 (but 6-8 recommended for redundancy)

**Solving:** Least-squares linear regression

- Input: 4+ pairs of (vector point, GPS point)
- Output: 6 parameters (a, b, c, d, tx, ty)
- Quality metric: RMS residual error

**Advantages:**

- Fast to compute
- Mathematically stable
- Good for "close enough" maps
- Minimum data requirement

**Limitations:**

- Cannot handle barrel/pincushion lens distortion
- Assumes constant error pattern across map

#### 2. Polynomial Transformation (Higher Accuracy)

**2nd order polynomial:**

```
x' = a₀ + a₁x + a₂y + a₃xy + a₄x² + a₅y²
y' = b₀ + b₁x + b₂y + b₃xy + b₄x² + b₅y²
```

**What it corrects:**

- All affine distortions (above)
- Barrel/pincushion lens distortion
- Curved warping from camera perspective
- Gradual scale changes across map

**Use case:** Camera at angle during photography, wide-angle lens

**Minimum points:** 6 (but 10+ recommended)

**Solving:** Least-squares polynomial fit

- Input: 6+ pairs of (vector point, GPS point)
- Output: 12 parameters (a₀-a₅, b₀-b₅)
- Quality metric: RMS residual error

**Advantages:**

- Corrects lens/perspective distortion
- Better for large maps
- Smooth transformation

**Limitations:**

- More parameters = needs more points
- Risk of overfitting with too few points
- Can extrapolate poorly outside control point range

#### 3. Thin Plate Spline (Maximum Flexibility)

**Concept:** Smooth interpolation surface through control points (like bending a rubber sheet)

**Mathematical basis:** Radial basis functions (RBF)

```
f(x,y) = a₀ + a₁x + a₂y + Σᵢ wᵢ × φ(||P - Pᵢ||)
where φ(r) = r² log(r)  (TPS kernel)
```

**What it corrects:**

- All polynomial distortions (above)
- Arbitrary non-linear local deformations
- Different error patterns in different map regions

**Use case:** Multiple paper sheets with misalignments, complex scanning artifacts

**Minimum points:** 10 (but 20+ can be used)

**Solving:** RBF interpolation

- Input: 10+ pairs of (vector point, GPS point)
- Output: N+3 parameters (weights for each control point)
- Quality metric: RMS residual error, interpolation smoothness

**Advantages:**

- Maximum flexibility
- Handles complex distortions
- Smooth interpolation

**Limitations:**

- Requires more control points
- Slower computation
- Can oscillate if points badly distributed
- Extrapolates poorly far from control points

### Data Model

#### SVG Storage Format

**Add a new data layer in SVG:**

```xml
<svg xmlns="http://www.w3.org/2000/svg"
     width="2000" height="1500"
     viewBox="0 0 2000 1500"
     data-meters-per-unit="2.5"
     data-north-bearing="45"
     data-gps-origin-x="0"
     data-gps-origin-y="0"
     data-gps-origin-lat="60.123456"
     data-gps-origin-lon="24.987654">

  <!-- New: Control points layer -->
  <g data-layer="control-points" class="control-points-data">
    <circle data-id="cp-001"
            cx="150" cy="200"
            data-vector-x="150"
            data-vector-y="200"
            data-gps-lat="60.12345"
            data-gps-lon="24.98765"
            data-name="Entrance gate"
            data-accuracy="high"
            r="5" class="control-point"/>

    <circle data-id="cp-002"
            cx="500" cy="100"
            data-vector-x="500"
            data-vector-y="100"
            data-gps-lat="60.34567"
            data-gps-lon="24.67890"
            data-name="Old oak tree"
            data-accuracy="medium"
            r="5" class="control-point"/>

    <circle data-id="cp-003"
            cx="450" cy="600"
            data-vector-x="450"
            data-vector-y="600"
            data-gps-lat="60.23456"
            data-gps-lon="24.78901"
            data-name="Chapel door"
            data-accuracy="high"
            r="5" class="control-point"/>
  </g>

  <!-- Transformation metadata -->
  <metadata>
    <data-transformation-model>affine</data-transformation-model>
    <data-transformation-parameters>
      a=0.98 b=0.02 c=-0.01 d=0.99 tx=5.3 ty=-2.1
    </data-transformation-parameters>
    <data-rms-error-meters>0.23</data-rms-error-meters>
    <data-point-count>3</data-point-count>
  </metadata>

  <!-- Rest of map... -->
  <g data-layer="sections">...</g>
  <g data-layer="rows">...</g>
</svg>
```

**Key attributes:**

| Attribute                        | Purpose                   | Example                       |
| -------------------------------- | ------------------------- | ----------------------------- |
| `data-id`                        | Unique control point ID   | `cp-001`                      |
| `data-vector-x`, `data-vector-y` | Vector coordinates        | `150`, `200`                  |
| `data-gps-lat`, `data-gps-lon`   | GPS coordinates (decimal) | `60.12345`, `24.98765`        |
| `data-name`                      | Readable name/landmark    | "Entrance gate"               |
| `data-accuracy`                  | Quality indicator         | `high`, `medium`, `low`       |
| `data-transformation-model`      | Active model              | `affine`, `polynomial`, `tps` |
| `data-rms-error-meters`          | Overall accuracy          | `0.23`                        |

#### Schema Updates

Add to `src/shared/svg/schema.js`:

```javascript
// Control point attributes
DATA_ATTRIBUTES.push(
  'data-vector-x',
  'data-vector-y',
  'data-gps-lat',
  'data-gps-lon',
  'data-name',
  'data-accuracy',
  'data-transformation-model',
  'data-rms-error-meters',
  'data-point-count',
);

// New layer kind
LAYER_KINDS.push('control-points');
```

---

## User Workflow

### Setting Up Control Points

**Editor Tool: "Calibrate map points"**

1. **Activate tool**
   - User clicks "Calibrate map points" button
   - Tool mode active (cursor changes)

2. **Add control points (repeat N times, N ≥ 4)**
   - Click on a known location on the map (vector space)
   - Dialog appears asking for:
     - Landmark name (e.g., "Entrance gate", "Cemetery cross")
     - GPS coordinates (manual entry OR device GPS on mobile)
     - Accuracy confidence: High/Medium/Low
   - Point marked on map with label
   - System stores: (vector-x, vector-y) ↔ (lat, lon)

3. **Transformation solved automatically**
   - After 4 points: Affine transformation computed
   - After 6+ points: Option to try polynomial
   - After 10+ points: Option to try TPS
   - System shows:
     - RMS residual error (overall accuracy)
     - Per-point error (which points are problematic)
     - Recommended model based on error distribution

4. **Review and adjust**
   - User sees transformation quality stats
   - Can edit/delete individual points
   - Can add more points to improve accuracy
   - Preview: Toggle between old and new transformation

5. **Save**
   - Control points and transformation saved to SVG
   - Becomes the new standard for all GPS conversions

### During Normal Map Usage

**Automatic transformation selection:**

```
When converting vector point (x, y) to GPS:

if control-points layer exists:
  apply transformation (affine/polynomial/tps)
  return (lat, lon)
else:
  use fallback (old system: GPS origin + scale + north)
```

---

## Implementation Phases

### Phase 1: Core System (Foundation)

**Files to create:**

- `src/web/admin/core/controlPointsOps.js` (transform solvers)

**Features:**

- Add/remove/list control points
- Affine solver (least-squares)
- Transform: `vectorToGPSWithControl(root, x, y)` → (lat, lon)
- UI: Add control point tool in toolbar
- Validation: Minimum point checking, residual calculation

**Estimated effort:** 2-3 days

### Phase 2: Visualization & QA

**Features:**

- Show control points as overlay markers in editor
- Display per-point residual errors
- Display overall RMS error
- Color-code points by quality
- Delete/edit point UI
- Warning system for low accuracy

**Estimated effort:** 1-2 days

### Phase 3: Advanced Models (Future)

**Features:**

- Polynomial solver (order selection)
- TPS solver (radial basis functions)
- Model comparison tool
- Model selection guidance

**Estimated effort:** 3-5 days

---

## Design Decisions

### Q1: When to Use Control Points vs. Single Origin?

**Decision:**

- If control points exist → use control point transformation
- Otherwise → fall back to single GPS origin (backward compatible)
- This requires minimal code changes to existing `vectorToGPS()` function

**Rationale:**

- Zero breaking changes for existing maps
- Gradual adoption possible
- Can add control points to existing maps incrementally

### Q2: Where to Store Transformation Parameters?

**Decision:** Store computed transformation parameters in SVG metadata

```xml
<metadata>
  <data-transformation-model>affine</data-transformation-model>
  <data-transformation-parameters>a=... b=... ...</data-transformation-parameters>
</metadata>
```

**Alternatives considered:**

- Recalculate every time from control points (slower, cleaner)
- Store in separate JSON file (complicates export)

**Rationale:** Fast lookup + self-contained SVG

### Q3: Minimum Points Policy?

**Decision:**

- Affine: 4 points minimum, 6-8 recommended
- Polynomial: 6 points minimum, 10+ recommended
- TPS: 10 points minimum

**Rationale:**

- 4 points = exactly determined affine (no redundancy for error checking)
- 6+ points = can verify fit quality
- 10+ points = needed for polynomial stability
- Automatic model suggestion based on N

### Q4: User Experience for Dense Maps?

**Problem:** Adding 10+ control points via manual clicks could be tedious

**Solutions (future phases):**

1. Import from spreadsheet/CSV
2. Batch geocoding API integration
3. Landmarks database (pre-populate known graveyards)
4. Visual guides (overlays of similar known maps)

**Current phase:** Manual entry only (acceptable for initial setup)

### Q5: What About Mobile?

**Current GPS tool:** Already has device geolocation

**Control points on mobile:**

- Click on map (vector space) → auto-fetches device GPS
- If no device GPS available → allow manual entry
- Significantly faster workflow than desktop manual entry

---

## Accuracy Analysis

### Expected Improvements

| Scenario                  | Current (1 point) | With 6 Affine Points | With 10+ TPS Points |
| ------------------------- | ----------------- | -------------------- | ------------------- |
| Near origin               | ±2m               | ±2m                  | ±0.3m               |
| 100m from origin          | ±5m               | ±3m                  | ±0.5m               |
| 200m away                 | ±10-15m           | ±4m                  | ±0.8m               |
| Map corners               | ±20-30m           | ±5-8m                | ±1m                 |
| Across full 300m cemetery | Varies 2-30m      | Consistent ±4m       | Consistent ±0.5-1m  |

### Error Sources Addressed

| Error Source            | Current | Affine    | Polynomial | TPS |
| ----------------------- | ------- | --------- | ---------- | --- |
| Translation offset      | ✓       | ✓         | ✓          | ✓   |
| Uniform rotation        | ✓       | ✓         | ✓          | ✓   |
| Non-uniform scale       | ✗       | ✓         | ✓          | ✓   |
| Camera tilt/perspective | ✗       | ✗         | ✓          | ✓   |
| Lens barrel/pincushion  | ✗       | ✗         | ✓          | ✓   |
| Local deformations      | ✗       | ✗         | (partial)  | ✓   |
| Sheet misalignments     | ✗       | (partial) | ✓          | ✓   |

### How to Achieve 10cm Target

**Strategy:**

1. Place control points at known landmarks (physical features you can verify)
   - Cemetery entrance/gate (high confidence)
   - Monument/chapel corners (high confidence)
   - Tree locations (medium confidence)
   - Grave corners if surveyed (high confidence)

2. Use Affine for initial setup (6+ points)
   - Should achieve 20-50cm accuracy across cemetery

3. If still above 10cm error:
   - Add more points (8-10 total)
   - Switch to polynomial model
   - Should achieve 5-15cm accuracy

4. If still need better:
   - Gather 15+ control points
   - Use TPS model
   - Achieves 10cm or better

**Key insight:** 10cm accuracy requires:

- Good control point distribution (across full map, not just center)
- High-confidence landmarks (better than ±20cm themselves)
- Minimum 8-10 control points for typical cemetery
- Likely polynomial or TPS model

---

## Technical Implementation Notes

### Coordinate System Conventions

**Important:** Control points transforms must handle coordinate systems correctly:

1. **Vector space:**
   - Origin (0, 0) at SVG top-left
   - X increases rightward, Y increases downward (screen coords)

2. **GPS space:**
   - Latitude: -90° (South) to +90° (North)
   - Longitude: -180° (West) to +180° (East)
   - Coordinates in decimal degrees

3. **Transformation chain:**
   ```
   Vector (x, y) [screen coords: Y down]
     → Affine/Polynomial/TPS transform
     → Intermediate (x', y') [still screen coords]
     → Convert to meters using scale
     → Apply north rotation (compass → math coords)
     → Apply GPS offset (origin translation)
     → Final GPS (lat, lon)
   ```

**Critical:** When solving transformation, must NOT apply scale/north/origin again. Control points directly map vector → GPS.

### Algorithm Pseudo-code

**Affine Solver:**

```
function solveAffine(controlPoints) {
  // controlPoints = [{vector: {x, y}, gps: {lat, lon}}, ...]

  // Convert GPS to meters from origin
  for each point:
    meters_x = (lon - origin.lon) * cos(lat) * metersPerDegree
    meters_y = (lat - origin.lat) * metersPerDegree

  // Build matrix equation: A * params = B
  A = []  // 2N x 6 matrix
  B = []  // 2N x 1 vector

  for i = 1 to N:
    A[2i] = [x_i, y_i, 1, 0, 0, 0]
    A[2i+1] = [0, 0, 0, x_i, y_i, 1]
    B[2i] = meters_x[i]
    B[2i+1] = meters_y[i]

  // Solve via least-squares: (A^T A)^-1 A^T B
  params = lstsq(A, B)  // returns [a, b, tx, c, d, ty]

  return params
}

function transformWithAffine(x, y, params) {
  [a, b, tx, c, d, ty] = params
  x_transformed = a*x + b*y + tx
  y_transformed = c*x + d*y + ty
  return {x: x_transformed, y: y_transformed}
}
```

---

## Open Questions for Future Discussion

1. **Should we support mixed confidence levels?**
   - Weight control points by user-provided confidence?
   - Robust regression (downweight outliers)?

2. **What's the UI for model selection?**
   - Auto-select based on error?
   - Dropdown menu?
   - Comparison view?

3. **Should transformation be editable after save?**
   - Add/remove points and re-solve?
   - Edit point coordinates?
   - Lock for stability?

4. **Export/import control points?**
   - CSV format for sharing with other mappers?
   - Import from external surveyors?

5. **Validation framework?**
   - Warn if points form degenerate configuration?
   - Suggest adding points in sparse regions?
   - Cross-validation error metrics?

---

## References

- Affine transformations: standard computer graphics
- Polynomial warping: "Thin-plate spline" and polynomial image warping literature
- Least-squares solving: Numerical Recipes, LAPACK documentation
- TPS: "Thin-Plate Splines" Bookstein (1989)
- Control points in GIS: Standard practice in georeferencing (GDAL, ArcGIS)

---

## Approval & Sign-Off

- **Proposed by:** Copilot
- **Reviewed by:** jsilvanus
- **Status:** ✅ Design Phase (Documentation Only)
- **Next step:** Implementation planning when user ready
