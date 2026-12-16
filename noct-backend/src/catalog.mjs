const examples = [
  ['plushpepe-239', 'Plush Pepe', 'characters'],
  ['lolpop-12548', 'Lol Pop', 'treats'],
  ['durovscap-96', 'Durov’s Cap', 'accessories'],
  ['diamondring-5087', 'Diamond Ring', 'accessories'],
  ['preciouspeach-1', 'Precious Peach', 'treats'],
  ['santahat-12686', 'Santa Hat', 'accessories'],
  ['snoopdogg-301', 'Snoop Dogg', 'characters'],
  ['snakebox-175486', 'Snake Box', 'characters']
];

export const gifts = examples.map(([slug, name, category]) => ({
  slug,
  name,
  category,
  serial: Number(slug.split('-').at(-1)),
  imageUrl: `https://nft.fragment.com/gift/${slug}.webp`,
  telegramUrl: `https://t.me/nft/${slug}`
}));
