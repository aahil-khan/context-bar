import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

export default class ContextBarExtension extends Extension {
    enable() {
        this._buildPanel();
        this._setLabel('hello world');
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
        this._label = null;
    }

    _buildPanel() {
        this._indicator = new PanelMenu.Button(0.0, this.metadata.name, false);

        this._label = new St.Label({
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._indicator.add_child(this._label);

        Main.panel.addToStatusArea(this.uuid, this._indicator);
    }

    _setLabel(text) {
        if (this._label)
            this._label.text = text ?? '';
    }
}
