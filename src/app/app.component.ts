import {
  AfterViewInit,
  Component,
  ElementRef,
  NgZone,
  OnDestroy,
  ViewChild,
  computed,
  signal,
} from '@angular/core';
import * as L from 'leaflet';

export interface LatLngPoint {
  lat: number;
  lng: number;
}

export interface FireParticle extends LatLngPoint {
  id: string;
  generation: number;
}

export interface FireSimulationState {
  origin: LatLngPoint | null;
  active: FireParticle[];
  burned: FireParticle[];
  seenKeys: Set<string>;
  created: number;
  tick: number;
}

export interface FireModelParameters {
  ignitionPotential: number;
  baseSpreadMeters: number;
  windSpeedKmh: number;
  windDirectionDeg: number;
  humidityPercent: number;
  fuelLoad: number;
  slopeGradePercent: number;
  slopeAspectDeg: number;
  containmentPercent: number;
  spottingChancePercent: number;
  variabilityPercent: number;
  maxRadiusKm: number;
}

export interface ExpansionOptions extends FireModelParameters {
  maxParticles: number;
  maxNewPerTick: number;
}

export interface ModelMetricSnapshot {
  headRateMeters: number;
  flankRateMeters: number;
  backingRateMeters: number;
  ignitionProbabilityPercent: number;
  containmentFactor: number;
}

interface ParameterControl {
  key: keyof FireModelParameters;
  label: string;
  unit: string;
  min: number;
  max: number;
  step: number;
  description: string;
}

interface SpreadEvaluation {
  probability: number;
  distanceMeters: number;
  windFactor: number;
  humidityFactor: number;
  fuelFactor: number;
  slopeFactor: number;
  containmentFactor: number;
}

export const SAMA_CENTER: LatLngPoint = { lat: -21.583, lng: -64.983 };
export const DEFAULT_MODEL_PARAMETERS: FireModelParameters = {
  ignitionPotential: 5,
  baseSpreadMeters: 220,
  windSpeedKmh: 18,
  windDirectionDeg: 245,
  humidityPercent: 34,
  fuelLoad: 6.5,
  slopeGradePercent: 18,
  slopeAspectDeg: 80,
  containmentPercent: 0,
  spottingChancePercent: 6,
  variabilityPercent: 34,
  maxRadiusKm: 9,
};
export const DEFAULT_EXPANSION_OPTIONS: ExpansionOptions = {
  ...DEFAULT_MODEL_PARAMETERS,
  maxParticles: 1200,
  maxNewPerTick: 54,
};

const PARAMETER_CONTROLS: ParameterControl[] = [
  {
    key: 'ignitionPotential',
    label: 'Potencial de ignicion',
    unit: '/10',
    min: 1,
    max: 10,
    step: 0.5,
    description: 'Multiplica la probabilidad base de activar nuevas celdas.',
  },
  {
    key: 'baseSpreadMeters',
    label: 'Propagacion base',
    unit: 'm/tick',
    min: 60,
    max: 620,
    step: 10,
    description: 'Distancia nominal por intervalo antes de viento y terreno.',
  },
  {
    key: 'windSpeedKmh',
    label: 'Velocidad del viento',
    unit: 'km/h',
    min: 0,
    max: 80,
    step: 1,
    description: 'Aumenta el avance en la direccion del viento.',
  },
  {
    key: 'windDirectionDeg',
    label: 'Direccion del viento',
    unit: 'deg',
    min: 0,
    max: 359,
    step: 1,
    description: 'Rumbo hacia donde empuja el frente de fuego.',
  },
  {
    key: 'humidityPercent',
    label: 'Humedad relativa',
    unit: '%',
    min: 5,
    max: 95,
    step: 1,
    description: 'Reduce probabilidad y distancia de propagacion.',
  },
  {
    key: 'fuelLoad',
    label: 'Carga combustible',
    unit: '/10',
    min: 1,
    max: 10,
    step: 0.1,
    description: 'Representa continuidad y disponibilidad de vegetacion.',
  },
  {
    key: 'slopeGradePercent',
    label: 'Pendiente',
    unit: '%',
    min: 0,
    max: 70,
    step: 1,
    description: 'Acelera el avance cuando el frente sube ladera.',
  },
  {
    key: 'slopeAspectDeg',
    label: 'Orientacion de ladera',
    unit: 'deg',
    min: 0,
    max: 359,
    step: 1,
    description: 'Rumbo de maxima subida usado por el factor topografico.',
  },
  {
    key: 'containmentPercent',
    label: 'Contencion operativa',
    unit: '%',
    min: 0,
    max: 90,
    step: 1,
    description: 'Reduce la activacion de nuevas celdas.',
  },
  {
    key: 'spottingChancePercent',
    label: 'Focos secundarios',
    unit: '%',
    min: 0,
    max: 35,
    step: 1,
    description: 'Probabilidad de generar saltos por pavesas.',
  },
  {
    key: 'variabilityPercent',
    label: 'Variabilidad',
    unit: '%',
    min: 0,
    max: 80,
    step: 1,
    description: 'Dispersa la distancia de cada celda candidata.',
  },
  {
    key: 'maxRadiusKm',
    label: 'Radio de analisis',
    unit: 'km',
    min: 2,
    max: 20,
    step: 0.5,
    description: 'Limita la propagacion alrededor del punto inicial.',
  },
];

const EARTH_RADIUS_METERS = 6371000;
const FIRE_CELL_RADIUS_METERS = 85;
const FIRE_CELL_AREA_HECTARES =
  (Math.PI * FIRE_CELL_RADIUS_METERS * FIRE_CELL_RADIUS_METERS) / 10000;

@Component({
  selector: 'app-root',
  imports: [],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App implements AfterViewInit, OnDestroy {
  @ViewChild('map', { static: true })
  private readonly mapContainer?: ElementRef<HTMLDivElement>;

  protected readonly parameterControls = PARAMETER_CONTROLS;
  protected readonly modelParameters = signal<FireModelParameters>({
    ...DEFAULT_MODEL_PARAMETERS,
  });
  protected readonly isRunning = signal(false);
  protected readonly hasOrigin = signal(false);
  protected readonly speedMs = signal(420);
  protected readonly activeCount = signal(0);
  protected readonly burnedCount = signal(0);
  protected readonly totalCells = signal(0);
  protected readonly originText = signal('Sin punto inicial');
  protected readonly statusText = signal('Esperando foco inicial');
  protected readonly speedLabel = computed(() => `${this.speedMs()} ms`);
  protected readonly estimatedArea = computed(() =>
    (this.totalCells() * FIRE_CELL_AREA_HECTARES).toFixed(1),
  );
  protected readonly modelMetrics = computed(() => calculateModelMetrics(this.modelParameters()));
  protected readonly spreadRatio = computed(() => {
    const metrics = this.modelMetrics();
    return (metrics.headRateMeters / Math.max(metrics.backingRateMeters, 1)).toFixed(1);
  });

  private map?: L.Map;
  private fireLayer?: L.LayerGroup;
  private timerId?: ReturnType<typeof setInterval>;
  private simulationState = createEmptyFireState();

  constructor(private readonly zone: NgZone) {}

  ngAfterViewInit(): void {
    const mapElement = this.mapContainer?.nativeElement;

    if (!mapElement || !this.canUseLeaflet()) {
      return;
    }

    this.zone.runOutsideAngular(() => {
      this.map = L.map(mapElement, {
        attributionControl: true,
        zoomControl: false,
      }).setView([SAMA_CENTER.lat, SAMA_CENTER.lng], 11);

      L.control.zoom({ position: 'bottomright' }).addTo(this.map);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; OpenStreetMap contributors',
        maxZoom: 18,
      }).addTo(this.map);

      this.fireLayer = L.layerGroup().addTo(this.map);
      this.map.on('click', (event: L.LeafletMouseEvent) => {
        this.zone.run(() => this.startSimulationAt(event.latlng));
      });

      setTimeout(() => this.map?.invalidateSize(), 0);
    });
  }

  ngOnDestroy(): void {
    this.stopTimer();
    this.map?.off();
    this.map?.remove();
  }

  startSimulationAt(point: LatLngPoint): void {
    this.stopTimer();
    this.simulationState = createInitialFireState(point);
    this.isRunning.set(true);
    this.syncStats('Propagacion activa');
    this.renderFire();
    this.startTimer();
  }

  toggleSimulation(): void {
    if (!this.hasOrigin()) {
      this.statusText.set('Selecciona un punto en el mapa');
      return;
    }

    if (this.isRunning()) {
      this.isRunning.set(false);
      this.stopTimer();
      this.syncStats('Simulacion pausada');
      return;
    }

    this.isRunning.set(true);
    this.syncStats('Propagacion activa');
    this.startTimer();
  }

  resetSimulation(): void {
    this.stopTimer();
    this.isRunning.set(false);
    this.simulationState = resetFireState();
    this.fireLayer?.clearLayers();
    this.syncStats('Esperando foco inicial');
  }

  setSpeed(value: number): void {
    this.speedMs.set(clamp(Math.round(value), 120, 900));

    if (this.isRunning()) {
      this.startTimer();
    }
  }

  setModelParameter(key: keyof FireModelParameters, value: number): void {
    const control = PARAMETER_CONTROLS.find((item) => item.key === key);

    if (!control) {
      return;
    }

    const nextValue = clamp(value, control.min, control.max);
    this.modelParameters.update((parameters) => ({
      ...parameters,
      [key]: nextValue,
    }));
  }

  parameterValue(key: keyof FireModelParameters): number {
    return this.modelParameters()[key];
  }

  formatParameterValue(key: keyof FireModelParameters): string {
    const value = this.parameterValue(key);

    if (key === 'fuelLoad' || key === 'ignitionPotential' || key === 'maxRadiusKm') {
      return value.toFixed(1);
    }

    return Math.round(value).toString();
  }

  private startTimer(): void {
    this.stopTimer();

    if (!this.hasOrigin()) {
      return;
    }

    this.timerId = setInterval(() => this.advanceFire(), this.speedMs());
  }

  private stopTimer(): void {
    if (this.timerId) {
      clearInterval(this.timerId);
      this.timerId = undefined;
    }
  }

  private advanceFire(): void {
    this.simulationState = expandFireFront(this.simulationState, {
      ...DEFAULT_EXPANSION_OPTIONS,
      ...this.modelParameters(),
    });

    this.renderFire();

    if (this.simulationState.active.length === 0) {
      this.isRunning.set(false);
      this.stopTimer();
      this.syncStats(
        this.simulationState.created >= DEFAULT_EXPANSION_OPTIONS.maxParticles
          ? 'Limite de analisis alcanzado'
          : 'Propagacion detenida',
      );
      return;
    }

    this.syncStats('Propagacion activa');
  }

  private renderFire(): void {
    if (!this.fireLayer) {
      return;
    }

    this.fireLayer.clearLayers();

    for (const particle of this.simulationState.burned) {
      L.circle([particle.lat, particle.lng], {
        radius: FIRE_CELL_RADIUS_METERS,
        stroke: false,
        fillColor: '#1f2937',
        fillOpacity: 0.34,
      }).addTo(this.fireLayer);
    }

    for (const particle of this.simulationState.active) {
      L.circle([particle.lat, particle.lng], {
        radius: FIRE_CELL_RADIUS_METERS * 1.65,
        stroke: false,
        fillColor: '#dc2626',
        fillOpacity: 0.28,
      }).addTo(this.fireLayer);

      L.circle([particle.lat, particle.lng], {
        radius: FIRE_CELL_RADIUS_METERS * 0.72,
        color: '#fde68a',
        weight: 1,
        opacity: 0.75,
        fillColor: '#f97316',
        fillOpacity: 0.92,
      }).addTo(this.fireLayer);
    }
  }

  private syncStats(message?: string): void {
    const { origin, active, burned } = this.simulationState;

    this.hasOrigin.set(Boolean(origin));
    this.activeCount.set(active.length);
    this.burnedCount.set(burned.length);
    this.totalCells.set(active.length + burned.length);

    if (origin) {
      this.originText.set(`${origin.lat.toFixed(4)}, ${origin.lng.toFixed(4)}`);
    } else {
      this.originText.set('Sin punto inicial');
    }

    if (message) {
      this.statusText.set(message);
    }
  }

  private canUseLeaflet(): boolean {
    return typeof window !== 'undefined' && 'ResizeObserver' in window;
  }
}

export function createEmptyFireState(): FireSimulationState {
  return {
    origin: null,
    active: [],
    burned: [],
    seenKeys: new Set<string>(),
    created: 0,
    tick: 0,
  };
}

export function resetFireState(): FireSimulationState {
  return createEmptyFireState();
}

export function createInitialFireState(origin: LatLngPoint): FireSimulationState {
  const firstParticle = createFireParticle(origin, 0, 1);
  return {
    origin: { lat: origin.lat, lng: origin.lng },
    active: [firstParticle],
    burned: [],
    seenKeys: new Set([fireGridKey(firstParticle)]),
    created: 1,
    tick: 0,
  };
}

export function expandFireFront(
  state: FireSimulationState,
  options: ExpansionOptions,
  random: () => number = Math.random,
): FireSimulationState {
  if (!state.origin || state.active.length === 0) {
    return {
      ...state,
      active: [],
      burned: [...state.burned, ...state.active],
      seenKeys: new Set(state.seenKeys),
      tick: state.tick + 1,
    };
  }

  const seenKeys = new Set(state.seenKeys);
  const burned = [...state.burned, ...state.active];
  const nextActive: FireParticle[] = [];
  const maxNew = Math.min(options.maxNewPerTick, options.maxParticles - state.created);
  const attemptsLimit = Math.max(maxNew * 12, options.ignitionPotential * 18);
  let attempts = 0;

  while (nextActive.length < maxNew && attempts < attemptsLimit) {
    attempts += 1;

    const source = state.active[Math.floor(random() * state.active.length)] ?? state.active[0];
    const isSpotting = random() * 100 < options.spottingChancePercent;
    const angle = isSpotting ? spottingBearing(options, random) : random() * Math.PI * 2;
    const evaluation = evaluateSpread(angle, options, random());

    if (random() > evaluation.probability) {
      continue;
    }

    const spottingMultiplier = isSpotting ? 2.2 + random() * 3.2 : 1;
    const point = movePoint(source, evaluation.distanceMeters * spottingMultiplier, angle);

    if (distanceMeters(state.origin, point) > options.maxRadiusKm * 1000) {
      continue;
    }

    const key = fireGridKey(point);

    if (seenKeys.has(key)) {
      continue;
    }

    seenKeys.add(key);
    nextActive.push(
      createFireParticle(point, source.generation + 1, state.created + nextActive.length + 1),
    );
  }

  return {
    origin: { ...state.origin },
    active: nextActive,
    burned,
    seenKeys,
    created: state.created + nextActive.length,
    tick: state.tick + 1,
  };
}

export function calculateModelMetrics(parameters: FireModelParameters): ModelMetricSnapshot {
  const head = evaluateSpread(toRadians(parameters.windDirectionDeg), parameters, 0.5);
  const flank = evaluateSpread(toRadians(parameters.windDirectionDeg + 90), parameters, 0.5);
  const backing = evaluateSpread(toRadians(parameters.windDirectionDeg + 180), parameters, 0.5);

  return {
    headRateMeters: head.distanceMeters,
    flankRateMeters: flank.distanceMeters,
    backingRateMeters: backing.distanceMeters,
    ignitionProbabilityPercent: head.probability * 100,
    containmentFactor: head.containmentFactor,
  };
}

export function fireGridKey(point: LatLngPoint): string {
  return `${point.lat.toFixed(4)}:${point.lng.toFixed(4)}`;
}

function evaluateSpread(
  bearingRadians: number,
  parameters: FireModelParameters,
  randomValue: number,
): SpreadEvaluation {
  const windAlignment = Math.cos(bearingRadians - toRadians(parameters.windDirectionDeg));
  const slopeAlignment = Math.cos(bearingRadians - toRadians(parameters.slopeAspectDeg));
  const ignitionFactor = clamp(0.16 + parameters.ignitionPotential * 0.065, 0.2, 0.86);
  const fuelFactor = clamp(0.38 + parameters.fuelLoad * 0.132, 0.5, 1.72);
  const humidityFactor = clamp(1.26 - parameters.humidityPercent / 100, 0.24, 1.18);
  const windFactor = clamp(1 + (parameters.windSpeedKmh / 48) * windAlignment, 0.38, 2.55);
  const slopeFactor = clamp(
    1 + (parameters.slopeGradePercent / 62) * Math.max(0, slopeAlignment),
    0.88,
    2.05,
  );
  const containmentFactor = clamp(1 - parameters.containmentPercent * 0.0092, 0.12, 1);
  const variability = parameters.variabilityPercent / 100;
  const variabilityFactor = clamp(1 - variability + randomValue * variability * 2, 0.35, 1.85);
  const probability = clamp(
    ignitionFactor * fuelFactor * humidityFactor * windFactor * slopeFactor * containmentFactor,
    0.02,
    0.96,
  );
  const distanceMeters = Math.max(
    18,
    parameters.baseSpreadMeters *
      fuelFactor *
      humidityFactor *
      windFactor *
      slopeFactor *
      containmentFactor *
      variabilityFactor,
  );

  return {
    probability,
    distanceMeters,
    windFactor,
    humidityFactor,
    fuelFactor,
    slopeFactor,
    containmentFactor,
  };
}

function spottingBearing(parameters: FireModelParameters, random: () => number): number {
  const spreadRadians = toRadians(42);
  return toRadians(parameters.windDirectionDeg) + (random() - 0.5) * spreadRadians;
}

function createFireParticle(
  point: LatLngPoint,
  generation: number,
  sequence: number,
): FireParticle {
  return {
    id: `fire-${generation}-${sequence}-${fireGridKey(point)}`,
    lat: point.lat,
    lng: point.lng,
    generation,
  };
}

function movePoint(
  point: LatLngPoint,
  distanceMetersValue: number,
  bearingRadians: number,
): LatLngPoint {
  const angularDistance = distanceMetersValue / EARTH_RADIUS_METERS;
  const lat1 = toRadians(point.lat);
  const lng1 = toRadians(point.lng);
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(angularDistance) +
      Math.cos(lat1) * Math.sin(angularDistance) * Math.cos(bearingRadians),
  );
  const lng2 =
    lng1 +
    Math.atan2(
      Math.sin(bearingRadians) * Math.sin(angularDistance) * Math.cos(lat1),
      Math.cos(angularDistance) - Math.sin(lat1) * Math.sin(lat2),
    );

  return { lat: toDegrees(lat2), lng: toDegrees(lng2) };
}

function distanceMeters(from: LatLngPoint, to: LatLngPoint): number {
  const latDistance = toRadians(to.lat - from.lat);
  const lngDistance = toRadians(to.lng - from.lng);
  const lat1 = toRadians(from.lat);
  const lat2 = toRadians(to.lat);
  const haversine =
    Math.sin(latDistance / 2) * Math.sin(latDistance / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(lngDistance / 2) * Math.sin(lngDistance / 2);

  return EARTH_RADIUS_METERS * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
}

function toRadians(value: number): number {
  return (value * Math.PI) / 180;
}

function toDegrees(value: number): number {
  return (value * 180) / Math.PI;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}
