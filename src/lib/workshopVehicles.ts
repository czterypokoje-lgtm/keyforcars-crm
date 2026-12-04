import { EXTRA_MODELS } from './carCatalogExtra.ts';

/*
 * The makes and models the KeyForCars price list offers as a ready template:
 * the office picks a make and sees every model as a row to fill in, instead of
 * typing car names. Built from the curated lineups in carCatalogExtra.ts (real
 * production models, not the webshop's parts fitment) plus the makes below
 * that the workshop sees and that file does not list.
 *
 * A template only: a make or model that is not here can still get a price
 * through "Prijs toevoegen", and then shows up in the grid as well.
 */

const MORE: Record<string, string[]> = {
  'alfa romeo': ['147', '156', '159', '166', 'Brera', 'Giulia', 'Giulietta', 'GT', 'MiTo', 'Spider', 'Stelvio', 'Tonale'],
  chrysler: ['300C', 'Grand Voyager', 'PT Cruiser', 'Sebring', 'Voyager'],
  cupra: ['Ateca', 'Born', 'Formentor', 'Leon', 'Tavascan', 'Terramar'],
  daihatsu: ['Charade', 'Copen', 'Cuore', 'Materia', 'Sirion', 'Terios', 'Trevis', 'YRV'],
  dodge: ['Caliber', 'Journey', 'Nitro', 'RAM'],
  ds: ['DS 3', 'DS 3 Crossback', 'DS 4', 'DS 5', 'DS 7', 'DS 9'],
  'land rover': ['Defender', 'Discovery', 'Discovery Sport', 'Freelander', 'Range Rover', 'Range Rover Evoque', 'Range Rover Sport', 'Range Rover Velar'],
  mg: ['MG3', 'MG4', 'MG5', 'EHS', 'HS', 'Marvel R', 'ZS'],
  polestar: ['Polestar 2', 'Polestar 3', 'Polestar 4'],
  rover: ['25', '45', '75', '200', '400', '600'],
  ssangyong: ['Korando', 'Musso', 'Rexton', 'Tivoli'],
  tesla: ['Model 3', 'Model S', 'Model X', 'Model Y'],
};

/** How a make is written on screen and stored; everything else gets its words capitalised. */
const LABELS: Record<string, string> = {
  bmw: 'BMW', 'mercedes-benz': 'Mercedes-Benz', citroen: 'Citroën', ds: 'DS', mg: 'MG', ssangyong: 'SsangYong',
};
const label = (key: string) => LABELS[key] ?? key.replace(/(^|[\s-])\w/g, (c) => c.toUpperCase());

export interface VehicleMake { make: string; models: string[] }

/** Every make with its models, both in alphabetical order. */
export const VEHICLE_MAKES: VehicleMake[] = Object.entries({ ...EXTRA_MODELS, ...MORE })
  .map(([key, models]) => ({ make: label(key), models: [...new Set(models)].sort((a, b) => a.localeCompare(b, 'nl', { numeric: true })) }))
  .sort((a, b) => a.make.localeCompare(b.make, 'nl'));
