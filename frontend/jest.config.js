const fs = require('fs');
const path = require('path');

const externalConfigPath = path.resolve(__dirname, '../tests/frontend/jest.config.js');

if (fs.existsSync(externalConfigPath)) {
  module.exports = require(externalConfigPath);
} else {
  module.exports = {
    testEnvironment: 'jsdom',
    roots: ['<rootDir>/src'],
    passWithNoTests: true,
    moduleDirectories: ['<rootDir>/node_modules', 'node_modules', '<rootDir>/src'],
    moduleNameMapper: {
      '\\.(css|less|sass|scss)$': 'identity-obj-proxy',
      '^@/(.*)$': '<rootDir>/src/$1',
    },
    transform: {
      '^.+\\.(js|jsx|mjs|cjs|ts|tsx)$': ['babel-jest', { presets: ['react-app'] }],
      '^(?!.*\\.(js|jsx|mjs|cjs|ts|tsx|css|json)$)': require.resolve('react-scripts/config/jest/fileTransform.js'),
    },
    resetMocks: true,
  };
}
