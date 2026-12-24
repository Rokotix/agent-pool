// The theme of the window itself: its background while nothing is painted, its title bar and the dialogs of the system.
// The page chooses; until it has, and with "system", the window looks like the computer.

const { ipcMain, nativeTheme } = require('electron');

// `--color-page` of src/ui/css/theme.css, which this process cannot read as a style. A test compares them.
const BACKGROUND = { dark: '#0f0f10', light: '#fff' };
const CHOICES = ['system', 'light', 'dark'];

const background = () => BACKGROUND[nativeTheme.shouldUseDarkColors ? 'dark' : 'light'];

/** `fromUi` says whether a message comes from the page; `getWindow` gives the window, if there is one. */
function followTheme({ fromUi, getWindow }) {
  ipcMain.handle('ap:theme', (e, choice) => {
    if (fromUi(e) && CHOICES.includes(choice)) nativeTheme.themeSource = choice;
  });
  nativeTheme.on('updated', () => getWindow()?.setBackgroundColor(background()));
}

module.exports = { background, followTheme };
