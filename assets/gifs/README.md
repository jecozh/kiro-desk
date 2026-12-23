# Demo GIFs

Referenced by the root README: `assets/demo.gif` (960×600 full-width demo) and, under this directory, `reconnect`, `chats`, `workspace`, `workflow`, `rendering`, `office`, `model-picker`, `settings` (800×500 feature GIFs shown at 85% width). Captures use the light theme.

Convert a recording at 8 fps:

    ffmpeg -i in.webm -vf "fps=8,scale=800:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=64[p];[b][p]paletteuse" out.gif

For the 960×600 full-width demo, use `scale=960:-1` instead of `scale=800:-1`.
