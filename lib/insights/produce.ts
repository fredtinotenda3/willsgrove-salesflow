/** Milestone 59 -- which picture goes with a product name (decoration only; the name is always written too). */
const PICTURES: readonly [RegExp, string][] = [
  [/sweet\s*potato/, "sweet-potato"],
  [/potato/, "potato"],
  [/pine\s*apple/, "pineapple"],
  [/(g\/?smith|granny|g\/del|golden del).*|apples?.*(g\/?smith|g\/del)/, "green-apple"],
  [/apple/, "apple"],
  [/banana/, "banana"],
  [/onion/, "onion"],
  [/tomato/, "tomato"],
  [/carrot/, "carrot"],
  [/grape/, "grapes"],
  [/water\s*melon/, "watermelon"],
  [/melon/, "melon"],
  [/mango/, "mango"],
  [/straw\s*berr/, "strawberry"],
  [/lemon|lime/, "lemon"],
  [/orange|naartjie|tangerine/, "orange"],
  [/kiwi/, "kiwi"],
  [/avocado|avo\b/, "avocado"],
  [/broccoli|cauliflower/, "broccoli"],
  [/lettuce|cabbage|pak\s*choi|spinach|rape|covo|kale|herb|parsley/, "greens"],
  [/cucumber|zucchini|baby\s*marrow|gem\s*squash/, "cucumber"],
  [/chill?i/, "chilli"],
  [/pepper/, "pepper"],
  [/mushroom/, "mushroom"],
  [/pear/, "pear"],
  [/peach|nectarine|apricot|plum/, "peach"],
  [/cherr/, "cherries"],
  [/ginger/, "ginger"],
  [/garlic/, "garlic"],
  [/brinjal|egg\s*plant|aubergine/, "eggplant"],
  [/corn|maize|mealie/, "corn"],
];

export function producePicture(product: string): string {
  const name = product.toLowerCase();
  return `/produce/${PICTURES.find(([re]) => re.test(name))?.[1] ?? "basket"}.webp`;
}
