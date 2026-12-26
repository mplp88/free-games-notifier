const axios = require('axios');
const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
const {
  saveNotifiedGame,
  cleanupExpiredGames,
  getAllGames,
  getEpicGames,
  getSteamGames,
} = require('../db/db');
const { Game } = require('../models/Game');
const UserAgent = require('user-agents');
const logger = require('../utils/logger');

const STEAM_API_URL = 'https://store.steampowered.com/api/appdetails';
const STEAM_API_CONCURRENCY = 5;

puppeteer.use(StealthPlugin());

async function checkGames(next, force) {
  if (!next && force) {
    return getAllGames();
  }

  await cleanupExpiredGames();

  const requests = [fetchEpicGames(next), fetchSteamGames(next)];

  const responses = await Promise.all(requests);

  const games = [...responses[0], ...responses[1]];

  if (!force) {
    for (const game of games) {
      await saveNotifiedGame(game);
    }
  }

  games.sort((a, b) => {
    const dateA = new Date(a.offer.endDate);
    const dateB = new Date(b.offer.endDate);

    return dateA - dateB;
  });

  await closeAllPages();

  return games;
}

async function checkEpicGames() {
  return getEpicGames();
}

async function checkSteamGames() {
  return getSteamGames();
}

async function fetchEpicGames(next) {
  try {
    const { data } = await axios.get(
      'https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions',
    );

    const games = next ? filterNextGames(data) : filterNewGames(data);

    return games.map((game) => {
      const freeGamesPath = game.categories.some((c) => c.path === 'bundles')
        ? 'bundles'
        : 'p';
      const urlDefault = 'https://store.epicgames.com/free-games';
      let slug = '';

      if (game.catalogNs && game.catalogNs.mappings.length !== 0) {
        slug = game.catalogNs.mappings[0].pageSlug;
      }

      if (slug === '') {
        slug = game.productSlug != '[]' ? game.productSlug : '';
      }

      const gameUrl = slug
        ? `https://www.epicgames.com/${freeGamesPath}/${slug}`
        : urlDefault;

      const imgageUrl = game.keyImages[0].url;

      return new Game(
        game.id,
        game.title,
        gameUrl,
        {
          startDate:
            game.promotions.promotionalOffers[0]?.promotionalOffers[0]
              .startDate ??
            game.promotions.upcomingPromotionalOffers[0].promotionalOffers[0]
              .startDate,
          endDate:
            game.promotions.promotionalOffers[0]?.promotionalOffers[0]
              .endDate ??
            game.promotions.upcomingPromotionalOffers[0].promotionalOffers[0]
              .endDate,
        },
        'epic',
        imgageUrl,
      );
    });
  } catch (error) {
    logger.error('Error fetching Epic games: ' + error.message);
    return [];
  }
}

let browserInstance = null;
let launchTime = Date.now();
const BROWSER_RESTART_TIME = parseInt(process.env.BROWSER_RESTART_TIME) || 2; // horas

process.on('SIGINT', async () => {
  logger.info('Cerrando bot por SIGINT...');
  await closeBrowser();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  logger.info('Cerrando bot por SIGTERM...');
  await closeBrowser();
  process.exit(0);
});

async function getBrowser() {
  const tiempoExcedido =
    Date.now() - launchTime > BROWSER_RESTART_TIME * 60 * 60 * 1000;

  if (!browserInstance || tiempoExcedido) {
    if (browserInstance) {
      logger.info('Reiniciando browser para liberar RAM...');
      try {
        const pages = await browserInstance.pages();
        await Promise.all(pages.map((page) => page.close()));
        await browserInstance.close();
      } catch (err) {
        logger.error('Error al cerrar instancia previa:', err);
      }
    }

    browserInstance = await puppeteer.launch({
      headless: 'shell',
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
      ],
    });

    launchTime = Date.now();
    logger.info('Browser lanzado correctamente');
  }

  return browserInstance;
}

async function closeBrowser() {
  if (browserInstance) {
    try {
      const pages = await browserInstance.pages();
      await Promise.all(pages.map((page) => page.close()));
      await browserInstance.close();
      browserInstance = null;
      logger.info('Browser cerrado limpiamente.');
    } catch (err) {
      logger.error('Error durante el cierre forzado del browser:', err);
    }
  }
}

async function closeAllPages() {
  const browser = await getBrowser();

  try {
    const pages = await browser.pages();
    for (const page of pages) {
      try {
        await page.close();
      } catch (err) {
        console.warn(`⚠️ Error al cerrar page: ${err.message}`);
      }
    }
    logger.info(`Se cerraron ${pages.length} páginas activas.`);
  } catch (err) {
    logger.error('Error al intentar cerrar páginas:', err);
  }
}

async function fetchSteamGames(next) {
  let page;
  try {
    if (next) return [];
    const url = 'https://steamdb.info/upcoming/free/';
    const browser = await getBrowser();
    page = await browser.newPage();

    const ua = new UserAgent({ deviceCategory: 'desktop' });
    await page.setUserAgent(ua.toString());
    logger.info(`User Agent: ${ua.toString()}`);

    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.app-history-row.app', { timeout: 10000 });

    const rawGames = await page.evaluate(() => {
      const rows = document.querySelectorAll('.app-history-row.app');
      const result = [];

      rows.forEach((row) => {
        const appId = row.getAttribute('data-appid');
        const titleEl = row.querySelector('.panel-sale-name b');
        const typeEl = row.querySelector('.cat');
        const dates = row.querySelectorAll('.panel-sale-time relative-time');
        const imageUrl = row.querySelector('.sale-image').getAttribute('src');
        const FREE_TO_KEEP = 'Free to Keep';

        const title = titleEl?.innerText.trim();
        const type = typeEl?.innerText.trim();
        const startDate = dates[0]?.getAttribute('datetime');
        const endDate = dates[1]?.getAttribute('datetime');

        if (
          appId &&
          appId !== '730' &&
          title &&
          type.toLowerCase().includes(FREE_TO_KEEP.toLowerCase()) &&
          new Date() < new Date(endDate)
        ) {
          result.push({
            id: appId,
            title,
            url: `https://store.steampowered.com/app/${appId}`,
            offer: { startDate, endDate },
            source: 'steam',
            imageUrl,
          });
        }
      });

      return result;
    });

    const games = rawGames.map(
      (game) =>
        new Game(
          game.id,
          game.title,
          game.url,
          game.offer,
          game.source,
          game.imageUrl,
        ),
    );

    await page.close();

    return await enrichSteamGames(games);
  } catch (error) {
    logger.error('Error fetching Steam games: ' + error.message);
    if (!page.isClosed())
      await page.screenshot({ path: 'logs\\puppeteer-error.png' });
    return [];
  }
}

async function enrichSteamGame(game) {
  try {
    const { data } = await axios.get(STEAM_API_URL, {
      params: {
        appids: game.id,
        cc: 'ar',
        l: 'english',
      },
      timeout: 10000,
    });

    const appData = data?.[game.id]?.data;

    if (!appData) {
      logger.warn(`Steam API no devolvió información para ${game.id}`);

      return game;
    }

    if (appData.type !== 'dlc') {
      return game;
    }

    const fullGame = appData.fullgame;

    if (!fullGame?.appid || !fullGame?.name) {
      logger.warn(`DLC ${game.id} sin información del juego base.`);

      return game;
    }

    game.isDlc = true;
    game.baseGame = fullGame.name;
    game.baseGameId = String(fullGame.appid);

    logger.info(`DLC detectado: ${game.title} → ${game.baseGame}`);

    return game;
  } catch (error) {
    logger.warn(
      `Error consultando Steam API para ${game.id}: ${error.message}`,
    );

    return game;
  }
}

async function enrichSteamGames(games) {
  const results = new Array(games.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < games.length) {
      const index = nextIndex++;

      results[index] = await enrichSteamGame(games[index]);
    }
  }

  const workers = Array.from(
    {
      length: Math.min(STEAM_API_CONCURRENCY, games.length),
    },
    () => worker(),
  );

  await Promise.all(workers);

  return results;
}

function filterNewGames(data) {
  return data.data.Catalog.searchStore.elements.filter(
    (game) =>
      game.promotions &&
      game.promotions.promotionalOffers.length > 0 &&
      game.promotions.promotionalOffers[0].promotionalOffers.some(
        (offer) => offer.discountSetting.discountPercentage == 0,
      ),
  );
}

function filterNextGames(data) {
  return data.data.Catalog.searchStore.elements.filter(
    (game) =>
      game.promotions &&
      game.promotions.upcomingPromotionalOffers.length > 0 &&
      game.promotions.upcomingPromotionalOffers[0].promotionalOffers.some(
        (offer) => offer.discountSetting.discountPercentage == 0,
      ),
  );
}

module.exports = { checkGames, checkEpicGames, checkSteamGames };
