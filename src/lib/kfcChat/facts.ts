import { COMPANY, SITES } from './site';

/*
 * Facts the KeyForCars chat may state without asking anyone: only what Key For
 * Cars publishes on its own shops (lib/kfcChat/site.ts says where). Shipping
 * costs, returns, payment, warranty and workshop prices are deliberately NOT
 * here: the WhatsApp knowledge draft has answers for some of them, but the
 * owner has not confirmed them. Those come from agent_knowledge (business_facts)
 * once confirmed, and until then the chat says it is not sure and offers a call
 * back.
 */

/**
 * What each kind of article is, what it is not, and what still has to be done
 * to it. General facts about the article type, plus the shop's own FAQ for
 * housings ("standaard niet voorzien van een transponder en een printplaat").
 * `mustCut` / `mustProgram` are null when it depends on the car: the agent
 * then says "ask us".
 */
export interface CategoryInfo {
  note: string;
  includes: string[];
  notIncluded: string[];
  mustCut: boolean | null;
  mustProgram: boolean | null;
}

export const CATEGORY_INFO: Record<string, CategoryInfo> = {
  behuizingen: {
    note:
      'Dit is een sleutelbehuizing (het omhulsel). Standaard zit er geen transponder en geen printplaat in: ' +
      'de elektronica uit de huidige sleutel gaat over in de nieuwe behuizing.',
    includes: ['sleutelbehuizing (het omhulsel)'],
    notIncluded: ['printplaat', 'transponder', 'batterij'],
    mustCut: null,
    mustProgram: null,
  },
  printplaten: {
    note: 'Dit is alleen de printplaat (PCB). Behuizing en sleutelbaard zitten er niet bij; de plaat moet op de auto worden ingeleerd.',
    includes: ['printplaat (PCB)'],
    notIncluded: ['behuizing', 'sleutelbaard'],
    mustCut: null,
    mustProgram: true,
  },
  sleutelbaarden: {
    note: 'Dit is een ongefreesde sleutelbaard. Hij moet op het slot worden gefreesd voordat hij past.',
    includes: ['ongefreesde sleutelbaard'],
    notIncluded: ['elektronica', 'behuizing'],
    mustCut: true,
    mustProgram: null,
  },
  transponders: {
    note: 'Dit is een losse transponderchip zonder behuizing of afstandsbediening. De chip moet op de auto worden ingeleerd.',
    includes: ['losse transponderchip'],
    notIncluded: ['behuizing', 'afstandsbediening'],
    mustCut: null,
    mustProgram: true,
  },
  afstandsbedieningen: {
    note:
      'Sleutel met afstandsbediening. De sleutelbaard moet op het slot worden gefreesd en de sleutel moet op de auto worden ingeleerd ' +
      '(aangemeld op de computer van de auto) voordat hij start en de centrale vergrendeling bedient.',
    includes: ['sleutel met afstandsbediening'],
    notIncluded: ['gefreesde sleutelbaard', 'inleren op de auto'],
    mustCut: true,
    mustProgram: true,
  },
  'smart-keys': {
    note: 'Smart key (keyless). Moet op de auto worden ingeleerd voordat hij werkt.',
    includes: ['smart key'],
    notIncluded: ['inleren op de auto'],
    mustCut: null,
    mustProgram: true,
  },
  batterijen: {
    note: 'Batterij voor in de sleutel.',
    includes: ['batterij'],
    notIncluded: [],
    mustCut: false,
    mustProgram: false,
  },
};

export const SHOP_FACT_TOPICS = ['company', 'hours', 'workshop', 'business_account'] as const;
export type ShopFactTopic = (typeof SHOP_FACT_TOPICS)[number];

export function shopFacts(topic?: ShopFactTopic) {
  const all = {
    company: {
      name: COMPANY.name,
      operator: `${COMPANY.operator}, KvK ${COMPANY.kvk}`,
      address: COMPANY.address,
      phone: COMPANY.phone,
      email: COMPANY.email,
      contact: COMPANY.contactPage,
      dealer: COMPANY.dealer,
      shops: `${SITES.keyforcars.host} (zakelijk) en ${SITES.klapsleutels.host} (particulier); dezelfde artikelen.`,
    },
    hours: {
      hours: COMPANY.hours,
      holidays: 'Onbekend: feestdagen staan nergens. Zeg niet dat het open of dicht is, verwijs naar telefoon.',
    },
    workshop: {
      services: COMPANY.services,
      where: COMPANY.address,
      priceAndAppointment:
        'Prijzen en afspraken voor werk in de werkplaats: alleen noemen als business_facts ze bevestigt. Anders request_callback.',
    },
    business_account: {
      rule: COMPANY.trade,
      register: COMPANY.registerPage,
      consumerShop: SITES.klapsleutels.origin,
    },
  };
  return topic ? { topic, data: all[topic] } : { topic: 'all', data: all };
}

export type HandoverReason =
  | 'onsite_job'
  | 'onsite_price'
  | 'order_problem'
  | 'complaint'
  | 'unknown_topic'
  | 'human_requested'
  | 'emergency';

export const HANDOVER_REASONS: HandoverReason[] = [
  'onsite_job',
  'onsite_price',
  'order_problem',
  'complaint',
  'unknown_topic',
  'human_requested',
  'emergency',
];

export function handover(reason: HandoverReason) {
  const emergency = reason === 'emergency';
  return {
    reason,
    phone: COMPANY.phone,
    phoneTel: COMPANY.phoneTel,
    email: COMPANY.email,
    contact: COMPANY.contactPage,
    hours: COMPANY.hours,
    say: emergency
      ? `Bel direct ${COMPANY.phone}. Bij direct gevaar: 112.`
      : `Een collega helpt u verder: bel ${COMPANY.phone} (${COMPANY.hours}) of mail ${COMPANY.email}.`,
    rule: 'Noem geen prijs, tijd of toezegging voor dit onderwerp.',
  };
}
