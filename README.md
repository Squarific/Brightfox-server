# Server

## Run in docker

To run the plugin server localy you need docker.
To start the server run: `docker-compose -f ./docker/docker-compose.yaml up --build -d --remove-orphans`

## How to use

```
const brightfoxServer = require('main-as-module.js');

brightfoxServer({
  permfolder: "folder/of/the/certs", // Should have a privkey.pem, cert.pem, chain.pem
  mysql: {
    host: "localhost",
    user: "user",
    password: "password",
    database: "database"
  },
  port: 8655 //any port
});

```

## API

### /plugins/list

### /plugins/new

### /plugins/retrieve

### /plugins/update

`PUT /plugins/update/:uuid` updates an owned plugin's `name` and `description`.
Authenticate with the JWT in the `bearer` body field. The route `:uuid` and JWT
identify the plugin; no `uuid` or `useruuid` body fields are required.

### /versions/list

### /versions/new

### /versions/retrieve

### /versions/update

Versions are immutable. Requests to `/versions/update` return `405 Method Not
Allowed`; create a new version with `/versions/new` instead.
