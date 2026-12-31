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

Creates a plugin row. Alongside `name`, `description` and `bearer`, clients may
send the store metadata fields `kind` (`mod` or `modpack`), `category`, `tags`
(comma-separated string or array) and `dependencies` (array of `{uuid, version?}`
entries, or a JSON/comma string). For a mod, dependencies are required mods; for
a modpack they are the included mods.

### /plugins/retrieve

### /plugins/upvote

`POST /plugins/upvote/:uuid` toggles the authenticated account's upvote on a
verified plugin. Send the JWT in the JSON `bearer` field. The response is
`{ upvoted, upvotes }`; owners cannot upvote their own mods. Plugin list,
retrieve and my-plugins responses include `upvotes` and `upvoted`.

### Plugin images

`POST /plugins/new` and `PUT /plugins/update/:uuid` accept an optional `image`
data URL (PNG, JPEG or GIF, max 4 MB, 4096×4096). Images are stored under
`routes/plugin-images/` and served at `/plugin-images/<filename>`; list,
retrieve and my-plugins responses include the resulting `image` URL. Omitting
`image` keeps the current image; passing `null` or an empty string removes it.

### /plugins/update

`PUT /plugins/update/:uuid` updates an owned plugin's `name` and `description`.
Authenticate with the JWT in the `bearer` body field. The route `:uuid` and JWT
identify the plugin; no `uuid` or `useruuid` body fields are required. Optional
`kind`, `category`, `tags` and `dependencies` fields update the store metadata
when supplied.

### /versions/list

### /versions/new

### /versions/retrieve

### /versions/update

Versions are immutable. Requests to `/versions/update` return `405 Method Not
Allowed`; create a new version with `/versions/new` instead.
