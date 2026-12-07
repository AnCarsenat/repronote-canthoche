# repronote-canthoche

Extension officielle de [repronote](https://github.com/AnCarsenat/repronote) : le **menu de la cantine** sur l'accueil, depuis les données ouvertes d'un site **Cant'Hoche** ([canthoche.fr](https://canthoche.fr) pour la Cité scolaire Hoche ; les autres établissements qui utilisent la même application marchent aussi).

- Les jours de la semaine en un coup d'œil, déjeuner et dîner (internat) en onglets.
- Les plats au choix, les labels (végé, bio, fait maison, origine France) et les couleurs nutritionnelles du site, avec leur légende.
- Option pour mettre en avant les plats végétariens, affichage compact.
- Fonctionne hors ligne avec le dernier menu reçu.

## Installer

Dans repronote : **Plugins → Extensions officielles**, puis « Installer » sur *repronote-canthoche*. Le widget « Menu de la cantine » apparaît ensuite dans « + Ajouter un widget ». Dans ses réglages ⚙, vous pouvez indiquer l'adresse d'un autre site Cant'Hoche.

## Ce qui est envoyé

Seulement une requête vers `<site>/api/menus` (https uniquement), **au plus une fois par heure** (10 minutes après un échec), partagée par toutes les cartes, sans cookie ni « referrer ». Rien sur l'élève n'est envoyé. Le dernier menu est gardé dans le navigateur.

Les données viennent du site Cant'Hoche, sous sa licence « réutilisation libre en citant la source » : la source et son avertissement (allergènes, approvisionnements) sont affichés sous chaque menu.

## Pour les développeurs

Une extension repronote est un dépôt avec le sujet `repronote-extension`, un manifeste `repronote-extension.json` (`id`, `name`, `description`, `version`, `entry`) et un module ES dont l'export par défaut est `setup(api)` et renvoie `{ widgets: [...] }`. Voir la section « Extensions officielles » du README de repronote.

Les extensions n'ont pas de bac à sable : repronote n'installe que celles des auteurs de repronote.

Licence : GPL-3.0-or-later, comme repronote.
