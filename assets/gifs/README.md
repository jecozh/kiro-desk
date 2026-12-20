# Demo GIFs

Referenced by the root README: reconnect, chats, workspace, workflow, rendering, model-picker, settings.

Convert a recording:

    ffmpeg -i in.webm -vf "fps=8,scale=800:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=64[p];[b][p]paletteuse" out.gif
