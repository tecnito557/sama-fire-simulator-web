import { TestBed } from '@angular/core/testing';
import {
  App,
  DEFAULT_EXPANSION_OPTIONS,
  DEFAULT_MODEL_PARAMETERS,
  SAMA_CENTER,
  calculateModelMetrics,
  createInitialFireState,
  expandFireFront,
  fireGridKey,
  resetFireState,
} from './app';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
    }).compileComponents();
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });

  it('should render the operational model interface', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();

    const compiled = fixture.nativeElement as HTMLElement;

    expect(compiled.querySelector('h1')?.textContent).toContain('Centro de propagacion Sama');
    expect(compiled.textContent).toContain('Cordillera de Sama');
    expect(compiled.textContent).toContain('P = clamp');
    expect(compiled.textContent).toContain('Variables');
    expect(compiled.querySelector('.map-canvas')).toBeTruthy();
  });

  it('should create the initial fire state', () => {
    const state = createInitialFireState(SAMA_CENTER);

    expect(state.origin).toEqual(SAMA_CENTER);
    expect(state.active).toHaveLength(1);
    expect(state.burned).toHaveLength(0);
    expect(state.seenKeys.has(fireGridKey(SAMA_CENTER))).toBe(true);
  });

  it('should reset the simulation state', () => {
    const state = resetFireState();

    expect(state.origin).toBeNull();
    expect(state.active).toHaveLength(0);
    expect(state.burned).toHaveLength(0);
    expect(state.seenKeys.size).toBe(0);
  });

  it('should expand without duplicate grid cells', () => {
    const state = createInitialFireState(SAMA_CENTER);
    const randomValues = [0.12, 0.26, 0.41, 0.67, 0.83, 0.34, 0.59, 0.91];
    let randomIndex = 0;
    const seededRandom = () => {
      const value = randomValues[randomIndex % randomValues.length];
      randomIndex += 1;
      return value;
    };

    const expanded = expandFireFront(
      state,
      {
        ...DEFAULT_EXPANSION_OPTIONS,
        ignitionPotential: 8,
        humidityPercent: 18,
        maxNewPerTick: 18,
      },
      seededRandom,
    );
    const keys = [...expanded.burned, ...expanded.active].map(fireGridKey);

    expect(expanded.active.length).toBeGreaterThan(0);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('should respect the visual particle cap', () => {
    let state = createInitialFireState(SAMA_CENTER);
    const randomValues = [0.07, 0.19, 0.31, 0.43, 0.55, 0.68, 0.79, 0.92];
    let randomIndex = 0;
    const seededRandom = () => {
      const value = randomValues[randomIndex % randomValues.length];
      randomIndex += 1;
      return value;
    };

    for (let tick = 0; tick < 12; tick += 1) {
      state = expandFireFront(
        state,
        {
          ...DEFAULT_EXPANSION_OPTIONS,
          ignitionPotential: 8,
          humidityPercent: 20,
          maxNewPerTick: 8,
          maxParticles: 12,
        },
        seededRandom,
      );
    }

    expect(state.created).toBeLessThanOrEqual(12);
    expect(state.active.length + state.burned.length).toBeLessThanOrEqual(12);
  });

  it('should reduce model output when humidity increases', () => {
    const dry = calculateModelMetrics({
      ...DEFAULT_MODEL_PARAMETERS,
      humidityPercent: 15,
    });
    const wet = calculateModelMetrics({
      ...DEFAULT_MODEL_PARAMETERS,
      humidityPercent: 85,
    });

    expect(dry.headRateMeters).toBeGreaterThan(wet.headRateMeters);
    expect(dry.ignitionProbabilityPercent).toBeGreaterThan(wet.ignitionProbabilityPercent);
  });

  it('should produce faster head spread than backing spread under wind', () => {
    const metrics = calculateModelMetrics({
      ...DEFAULT_MODEL_PARAMETERS,
      windSpeedKmh: 35,
      windDirectionDeg: 90,
    });

    expect(metrics.headRateMeters).toBeGreaterThan(metrics.backingRateMeters);
  });
});
