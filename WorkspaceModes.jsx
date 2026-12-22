import React from 'react';

export default function WorkspaceModes({ current, change }) {
  return (
    <nav className="workspace-modes" aria-label="Workspace mode">
      {(BEAMLINE_BUILD && change ? ['Control', 'Analysis'] : ['Analysis']).map(name =>
        name === current ? (
          <strong key={name} aria-current="page">
            {name}
          </strong>
        ) : (
          <button key={name} onClick={() => change(name)}>
            {name}
          </button>
        ),
      )}
    </nav>
  );
}
