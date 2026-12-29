import type { GraphTheme } from '@theclearsky/react-blender-nodes';

/** How the effects editor's graph looks (looks.css paints it; here are the names of its parts and what is drawn as data). */
export const GRAPH_LOOK: GraphTheme = {
  root: 'ng-graph',
  reactFlow: {
    colorMode: 'dark',
    background: { variant: 'lines', color: 'rgba(130, 106, 183, 0.10)', bgColor: 'transparent', gap: 48, lineWidth: 1 },
    miniMap: { bgColor: '#120e30', maskColor: 'rgba(7, 6, 26, 0.55)', maskStrokeColor: 'transparent', nodeColor: '#e9e2cf', nodeStrokeColor: 'transparent', nodeBorderRadius: 8, className: 'ng-minimap' },
    controls: { className: 'ng-controls' },
    connectionLine: { fallbackStrokeColor: '#d9a93c' },
  },
  node: { container: 'ng-node', header: 'ng-node-header', headerTitle: 'ng-node-title', body: 'ng-node-body', outputRow: 'ng-node-row', inputRow: 'ng-node-row' },
  contextMenu: { list: 'ng-menu', item: 'ng-menu-item', itemLabel: 'ng-menu-label', separator: 'ng-sep', submenuPanel: 'ng-menu' },
};
