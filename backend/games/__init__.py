"""Game registry. To add a game: create games/<key>/ with a GameModule
subclass, then add its instance here."""
from games.base import GameModule
from games.draw_guess import game as draw_guess
from games.sing_guess import game as sing_guess

# Order = order of the admin tabs and screen switcher (the order they're played).
GAMES: dict[str, GameModule] = {g.key: g for g in [draw_guess, sing_guess]}
