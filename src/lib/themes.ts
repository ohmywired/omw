import type { Given } from './registry.ts';

/** Names to have fun with: a new agent gets one of its theme's, and the theme's icon on its status line. */
export interface Theme {
  /** One character, two columns wide in every terminal. */
  icon: string;
  names: readonly string[];
}

const words = (text: string) => text.trim().split(/\s+/);

export const THEMES: Record<string, Theme> = {
  americans: {
    icon: '🗽',
    names: words(`
      Lincoln Washington Franklin Jefferson Hamilton Tubman Douglass Sojourner Twain Whitman Dickinson Thoreau Emerson
      Roosevelt Eleanor Parks King Chavez Sacagawea Sitting-Bull Geronimo Revere Betsy-Ross Edison Carver Wright Earhart
      Armstrong Glenn Sally-Ride Ali Jackie Babe-Ruth Owens Ella Duke Elvis Cash Hendrix Angelou Steinbeck Hemingway`),
  },
  cheese: {
    icon: '🧀',
    names: words(`
      Brie Gouda Cheddar Stilton Camembert Feta Halloumi Manchego Parmesan Pecorino Ricotta Mozzarella Burrata Gruyere
      Emmental Roquefort Gorgonzola Havarti Edam Jarlsberg Provolone Mascarpone Munster Raclette Reblochon Taleggio
      Wensleydale Limburger Paneer Colby Asiago Fontina Comte Cotija Leicester Lancashire Boursin Grana Quark Chevre`),
  },
  coffee: {
    icon: '☕',
    names: words(`
      Espresso Latte Mocha Cortado Macchiato Ristretto Lungo Americano Cappuccino Affogato Arabica Robusta Doppio Crema
      Breve Bombon Galao Bica Cubano Marocchino Romano Vienna Frappe Freddo Chemex Aeropress Moka Percolator Barista
      Sidamo Yirgacheffe Antigua Huila Tarrazu Kona Java Sumatra Geisha Bourbon Decaf`),
  },
  detectives: {
    icon: '🔎',
    names: words(`
      Sherlock Watson Mycroft Lestrade Marple Poirot Hastings Columbo Dupin Marlowe Spade Maigret Morse Lewis Rebus Vera
      Luther Monk Fletcher Magnum Cagney Lacey Clouseau Brown Wimsey Cuff Gamache Montalbano Wallander Salander Drew Hardy
      Velma Scooby Batman Conan Tintin Frost Barnaby Foyle`),
  },
  dinosaurs: {
    icon: '🦕',
    names: words(`
      Rex Raptor Stego Bronto Diplo Tricera Ankylo Ptera Allo Spino Iguanodon Compy Brachio Carno Dilo Galli Giga Megalo
      Ovi Pachy Parasaur Plesio Protoceratops Troodon Utah Velo Mosa Ichthyo Archaeo Maia Mussa Argentino Therizino
      Styraco Kentro Baryonyx Ceolo Edmonto Mamenchi Oura`),
  },
  hackers: {
    icon: '💻',
    names: words(`
      Zero-Cool Acid-Burn Crash-Override Cereal-Killer Phantom-Phreak Lord-Nikon Cap-n-Crunch Phreak Cipher Rootkit
      Zero-Day Daemon Segfault Nullbyte Overflow Backdoor Payload Sudo Grep Cron Chmod Regex Hexdump Localhost Loopback
      Stacktrace Honeypot Shellcode Botnet Firewall Wintermute Neuromancer Molly Case Elliot Joshua Falken Wopr Ping
      Kernel-Panic`),
  },
  matrix: {
    icon: '💊',
    names: words(`
      Neo Trinity Morpheus Tank Dozer Switch Apoc Mouse Cypher Oracle Smith Jones Niobe Keymaker Seraph Merovingian
      Persephone Architect Link Zee Ghost Sati Bane Lock Mifune Kid Roland Rhineheart Choi Dujour Trainman Sentinel
      Construct Red-Pill Blue-Pill White-Rabbit Spoon-Boy Deja-Vu Zion Logos`),
  },
  myths: {
    icon: '🐉',
    names: words(`
      Athena Apollo Artemis Hermes Hera Hades Persephone Prometheus Icarus Daedalus Odin Thor Loki Freya Baldur Fenrir
      Anansi Anubis Isis Osiris Horus Thoth Bastet Ganesha Lakshmi Hanuman Amaterasu Inari Raijin Quetzalcoatl Itzamna
      Pele Maui Sedna Baba-Yaga Morrigan Cernunnos Gilgamesh Enkidu Phoenix`),
  },
  pirates: {
    icon: '🦜',
    names: words(`
      Blackbeard Bonny Read Calico-Jack Kidd Flint Silver Hook Smee Sparrow Barbossa Hornigold Vane Roberts Avery Drake
      Morgan Teach Rackham Bellamy Low Every Tew Lafitte Cheng Grace Barbarossa Jolly-Roger Bosun Buccaneer Corsair
      Cutlass Galleon Keelhaul Marooner Parrot Plunder Spyglass Tortuga Doubloon`),
  },
  robots: {
    icon: '🤖',
    names: words(`
      Marvin Robby Gort Bender Rosie Gizmo Sprocket Cog Bolt Rivet Servo Piston Widget Dynamo Transistor Diode Capacitor
      Solenoid Beep Boop Clank Tinker Tick-Tock Talos Golem Automaton Droid Rover Probe Turbo Gearbox Whirr Pixel Glitch
      Flux Circuit Relay Beta Unit-7 Tin-Man`),
  },
  scientists: {
    icon: '🔬',
    names: words(`
      Curie Einstein Newton Darwin Galileo Turing Lovelace Hopper Tesla Feynman Bohr Planck Hawking Sagan Mendel Pasteur
      Faraday Maxwell Kepler Copernicus Hypatia Archimedes Euclid Gauss Euler Noether Ramanujan Bose Raman Meitner Hodgkin
      McClintock Goodall Carson Heisenberg Schrodinger Dirac Fermi Fleming Avicenna Alhazen Rosalind`),
  },
  space: {
    icon: '🚀',
    names: words(`
      Voyager Hubble Cassini Pioneer Rosetta Juno Kepler Sputnik Galileo Apollo Gemini Mercury Artemis Orion Perseus
      Andromeda Cassiopeia Vega Sirius Rigel Polaris Altair Antares Titan Europa Ganymede Callisto Io Triton Charon Ceres
      Halley Nebula Pulsar Quasar Nova Comet Eclipse Zenith Cosmo`),
  },
  wizards: {
    icon: '🧙',
    names: words(`
      Merlin Morgana Nimue Prospero Gandalf Radagast Saruman Circe Medea Hecate Dumbledore Minerva Hermione Rincewind
      Granny Ogg Magrat Ridcully Ged Ogion Tenar Howl Sophie Calcifer Schmendrick Belgarath Polgara Elminster Mordenkainen
      Bigby Tasha Raistlin Dresden Strange Norrell Faust Yennefer Triss Ciri Glinda`),
  },
};

/** A name a plugin may give: what an envelope, a command line and an ID never mix up. */
const AGENT_NAME = /^[A-Za-z][A-Za-z0-9-]{0,30}$/;
/** An icon: a character or two (an emoji may be several code points), no space. */
const AGENT_ICON = /^\S{1,8}$/;

/** The names and the icon a plugin (`file`) gives a new agent: its own, else its theme's. A wrong one throws. */
export function lookOf(given: Given & { theme?: string }, file: string): Pick<Given, 'names' | 'icon'> {
  const { names, icon, theme } = given;
  if (theme !== undefined && !Object.hasOwn(THEMES, theme)) {
    throw new Error(`Plugin ${file}: mint returned an unknown theme "${theme}". Themes: ${Object.keys(THEMES).join(', ')}.`);
  }
  if (names !== undefined) {
    if (!Array.isArray(names) || !names.length) throw new Error(`Plugin ${file}: mint must return names as a list, with at least one.`);
    for (const name of names) {
      if (!AGENT_NAME.test(name)) throw new Error(`Plugin ${file}: mint returned an invalid name "${name}": use letters, digits and -, starting with a letter, 31 at most.`);
    }
  }
  if (icon !== undefined && !AGENT_ICON.test(icon)) throw new Error(`Plugin ${file}: mint returned an invalid icon "${icon}": use one emoji or a character or two.`);
  const from = theme === undefined ? undefined : THEMES[theme];
  return { names: names ?? from?.names, icon: icon ?? from?.icon };
}
