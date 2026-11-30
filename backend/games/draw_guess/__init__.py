from games.draw_guess.engine import game
from games.draw_guess.router import admin_router

game.admin_router = admin_router

__all__ = ["game"]
