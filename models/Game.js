const { GameOffer } = require('./GameOffer');

class Game {
  constructor(
    id,
    title,
    url,
    offer,
    source,
    imageUrl,
    isDlc = false,
    baseGame = null,
    baseGameId = null,
  ) {
    this.id = id;
    this.title = title;
    this.url = url;

    const { startDate, endDate } = offer;
    this.offer = new GameOffer(startDate, endDate);

    this.source = source;
    this.imageUrl = imageUrl;

    this.isDlc = isDlc;
    this.baseGame = baseGame;
    this.baseGameId = baseGameId;
  }

  id = 0;
  title = '';
  url = '';
  source = 'unknown';
  imageUrl = '';

  isDlc = false;
  baseGame = null;
  baseGameId = null;
}

exports.Game = Game;
