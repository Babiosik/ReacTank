import { z } from 'zod';

/**
 * Procedural house styles (stage 14, data, not code). A map's house is a
 * rectangle + a style + a seed; `S/maps/houses.ts` turns them into a design
 * (floors, roof, colors, windows, door, porch, chimney) that the sim reads for
 * its height and the render builds from. Sizes are meters, colors '#rrggbb'.
 */
export const ROOF_KINDS = ['gable', 'hip', 'flat'] as const;
export type RoofKind = (typeof ROOF_KINDS)[number];
/** Wall finish = env atlas layer the render uses (medium+). */
export const HOUSE_FINISHES = ['plaster', 'brick', 'planks'] as const;
export type HouseFinish = (typeof HOUSE_FINISHES)[number];

const color = z.string().regex(/^#[0-9a-f]{6}$/i);
const range = z.tuple([z.number().min(0), z.number().min(0)]);

export const HouseStyleSchema = z
  .object({
    name: z.string().min(1).max(40),
    /** Floors [min, max]. */
    floors: z.tuple([z.number().int().min(1).max(4), z.number().int().min(1).max(4)]),
    floorHeight: z.number().min(2).max(6),
    roofs: z.array(z.enum(ROOF_KINDS)).min(1),
    /** Roof rise per meter of half-span [min, max] (pitched roofs). */
    roofPitch: range,
    finish: z.enum(HOUSE_FINISHES),
    walls: z.array(color).min(1),
    roofColors: z.array(color).min(1),
    trim: z.array(color).min(1),
    /** Meters between window centers along a wall; 0 = no windows. */
    windowSpacing: z.number().min(0).max(20),
    windowSize: z.tuple([z.number().positive().max(4), z.number().positive().max(4)]),
    /** Door [width, height]. */
    doorSize: z.tuple([z.number().positive().max(6), z.number().positive().max(5)]),
    /** Chance of a porch / a chimney. */
    porch: z.number().min(0).max(1),
    chimney: z.number().min(0).max(1),
  })
  .strict();
export type HouseStyle = z.infer<typeof HouseStyleSchema>;

/** A house footprint narrower than this (meters) is refused. */
export const MIN_HOUSE_SIDE = 3;

export const HOUSE_STYLES: Record<string, HouseStyle> = {
  hata: {
    name: 'Хата',
    floors: [1, 1],
    floorHeight: 2.7,
    roofs: ['hip', 'hip', 'gable'],
    roofPitch: [0.75, 1.05],
    finish: 'plaster',
    walls: ['#f1ece0', '#ebe4d0', '#e2e8ec', '#efe2bf', '#f4efe6'],
    roofColors: ['#8c6b3c', '#9d7d47', '#6f5b3b', '#7d5a2f'],
    trim: ['#3f6fa8', '#5a8a4a', '#8a3b2f', '#4b4b4b'],
    windowSpacing: 2.6,
    windowSize: [0.8, 0.9],
    doorSize: [0.9, 1.9],
    porch: 0.6,
    chimney: 0.75,
  },
  house2: {
    name: 'Двоповерховий будинок',
    floors: [2, 2],
    floorHeight: 2.9,
    roofs: ['gable', 'hip'],
    roofPitch: [0.5, 0.8],
    finish: 'brick',
    walls: ['#a85a43', '#b8694f', '#c9b79c', '#d8d2c4', '#9c4f3d'],
    roofColors: ['#7a2f2a', '#4b4f57', '#5d3b2a', '#6a6f75'],
    trim: ['#f0ece2', '#e6e0d0', '#3a3a3a'],
    windowSpacing: 2.4,
    windowSize: [0.9, 1.2],
    doorSize: [1, 2.1],
    porch: 0.5,
    chimney: 0.8,
  },
  barn: {
    name: 'Склад / сарай',
    floors: [1, 1],
    floorHeight: 3.8,
    roofs: ['gable', 'gable', 'flat'],
    roofPitch: [0.3, 0.55],
    finish: 'planks',
    walls: ['#8b6a4a', '#7c5a3e', '#9a9a92', '#6e5a48'],
    roofColors: ['#5a5f66', '#6b4a33', '#7b7f84', '#8a5a3a'],
    trim: ['#d8d0bc', '#3a3026', '#b04a3a'],
    windowSpacing: 5,
    windowSize: [0.9, 0.6],
    doorSize: [2.6, 3],
    porch: 0,
    chimney: 0.1,
  },
};

/** Style order for the editor's picker. */
export const HOUSE_STYLE_IDS = Object.keys(HOUSE_STYLES);
