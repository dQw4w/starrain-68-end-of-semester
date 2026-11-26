"""Game registry. To add a game: create games/<key>/ with a GameModule
subclass, then add its instance here."""
from games.base import GameModule
from games.sing_guess import game as sing_guess

GAMES: dict[str, GameModule] = {g.key: g for g in [sing_guess]}
