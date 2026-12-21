"""Set and verify the Finder layout without requiring Finder automation."""
from pathlib import Path
import sys

from dmgbuild import build_dmg
from ds_store import DSStore


POSITIONS = {'LinkDesk.app': (156, 116), 'Applications': (484, 116)}


def verify(volume):
    visible = {item.name for item in volume.iterdir() if not item.name.startswith('.')}
    if visible != set(POSITIONS) or not (volume / '.background.tiff').is_file():
        raise ValueError(f'Unexpected disk image contents: {visible}')
    with DSStore.open(str(volume / '.DS_Store'), 'r') as layout:
        for name, point in POSITIONS.items():
            if tuple(layout[name]['Iloc']) != point:
                raise ValueError(f'Unexpected Finder position for {name}')
        if layout['.']['icvp']['backgroundType'] != 2:
            raise ValueError('Missing installation arrow')


if __name__ == '__main__':
    if sys.argv[1] == 'build':
        build_dmg(sys.argv[3], 'LinkDesk', settings={
            'format': 'UDZO',
            'files': [sys.argv[2]],
            'symlinks': {'Applications': '/Applications'},
            'window_rect': ((180, 180), (640, 240)),
            'background': 'builtin-arrow',
            'icon_locations': POSITIONS,
            'icon_size': 112,
            'text_size': 14,
        })
    elif sys.argv[1] == 'verify':
        verify(Path(sys.argv[2]))
    else:
        raise ValueError('Expected build or verify')
